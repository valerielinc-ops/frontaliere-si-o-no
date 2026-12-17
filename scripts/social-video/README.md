# Kit dei video explainer verticali

Da un copione JSON (`explainer-v1`) a un MP4 1080×1920, 30 fps, H.264/AAC, con la
copertina JPEG e il rapporto di controllo. Il kit è **isolato**: ha il suo
`package.json`, non tocca le dipendenze del sito.

## Uso

```bash
npm ci --prefix scripts/social-video          # hyperframes 0.10.46, esatta
node scripts/social-video/build-explainer.mjs \
  --script=scripts/social-video/examples/article-vecchio-o-nuovo.json --out=/tmp/uscita
```

```js
import { buildExplainer } from './scripts/social-video/build-explainer.mjs';
const r = await buildExplainer(script, { outDir, synthesize, log });
// → { videoPath, coverPath, durationMs, width, height, bytes, sha256, voice, qa }
```

`buildExplainer` lancia un `Error` (con `err.qa` e `err.videoPath`) se un
controllo bloccante fallisce; `<id>-qa.json` viene scritto comunque.
Opzioni: `music` (percorso di un file audio: ducking e −19 dB sotto la voce),
`voiceId`, `workers`, `keepWork`, `skipAsr`.

Variabili: `SOCIAL_EXPLAINER_VOICE_PROVIDER` (default `fixture`),
`HYPERFRAMES_BIN` (percorso della CLI, altrimenti `node_modules/.bin`, altrimenti
`npx hyperframes@0.10.46`), `SOCIAL_EXPLAINER_WORKERS`, `FFMPEG_BIN`, `FFPROBE_BIN`.
La telemetria di HyperFrames è sempre spenta (`HYPERFRAMES_NO_TELEMETRY=1`, `DO_NOT_TRACK=1`).

## Come è fatto

| File | Ruolo |
|---|---|
| `lib/script-schema.mjs` | validazione e normalizzazione del copione (forma, lunghezze, 12 tipi di scena) |
| `lib/tts.mjs` | `synthesizeExplainerVoice`: provider intercambiabili; oggi solo `fixture` |
| `lib/align.mjs` | parole del copione ↔ tempi (provider o `hyperframes transcribe`), aggancio alle pause |
| `lib/compose.mjs` | **quando**: piano (eventi, effetti sonori, grafici, transizioni, ore del giorno) + HTML |
| `lib/scenes.mjs` | markup e piano di ogni tipo di scena, con auto-fit del testo (min 34 px) |
| `lib/scenery.mjs` | fondale SVG vivo: parallasse, lago, barca, treno TILO, dogana, ore del giorno |
| `assets/runtime.js` | **come**: timeline GSAP nel browser, legge il piano (nessun orologio, nessun caso) |
| `lib/audio.mjs` | voce + effetti sonori + musica opzionale, loudnorm a due passaggi, mux |
| `lib/qa.mjs` | controlli bloccanti (funzioni pure + esecuzione su file) |
| `tools/make-sfx.mjs` | genera gli effetti sonori originali (sintesi da codice) in `assets/sfx/` |
| `tools/gen-font-metrics.py` | metriche dei font per l'auto-fit (`lib/font-metrics.json`) |
| `tools/contact-sheet.mjs` | mosaico dei fotogrammi per la revisione a occhio |

Il video si renderizza **muto** e l'audio si applica con ffmpeg: il renderer di
HyperFrames alza l'audio di circa 3 dB; così il livello si misura sull'MP4 finale.

## Controlli bloccanti

Durata 25-90 s; 1080×1920, 30 fps, H.264/AAC, faststart; −14 LUFS ±1 e true peak
≤ −1 dBTP sull'MP4 finale; `hyperframes check` senza errori; nessun fotogramma
nero/uniforme > 0,3 s; ritrascrizione ≥ 90% delle parole (saltata col provider
`fixture`, che è un segnale e non parlato); nella zona card mai più di 1,8 s senza
variazione visibile (misurata sui pixel: ≥ 0,25% dei punti del riquadro cambia di
≥ 24/255 rispetto all'ultima variazione) e mai una card vuota > 0,3 s; lampeggi
≤ 3 al secondo; proporzioni dei grafici calcolate dal dato.

## Attaccare una voce vera

Un provider è un file `lib/tts-providers/<nome>.mjs` con
`export default async function synthesize(segments, { voiceId, outDir, env })` che
restituisce `{ wavPath, durationMs, words?, provider, voice }`. Poi
`SOCIAL_EXPLAINER_VOICE_PROVIDER=<nome>`. Dettagli in testa a `lib/tts.mjs`.

## Licenze

Font Space Grotesk e Inter: OFL (testi in `assets/fonts/`). GSAP 3.15.0: licenza
standard «no charge» (`assets/vendor/GSAP-LICENSE.txt`). Effetti sonori: originali,
generati da `tools/make-sfx.mjs`. Nessuna musica inclusa.
