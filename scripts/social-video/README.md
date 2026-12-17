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
`voiceId`, `workers`, `keepWork`. Non esiste nessuna opzione per saltare un controllo bloccante.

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
| `lib/scenery.mjs` | fondale SVG vivo: parallasse, lago, barca, treno viola del sito, ore del giorno; primo piano per rubrica (`border` dogana, `job` lungolago con gru, `article` stazione); stagione, meteo e ora di partenza dal seme (`sceneryVariant`) |
| `lib/motifs.mjs` | gli oggetti animati del gancio (`show.motif`: `clock` `queue` `money` `jobs` `document` `question`) |
| `assets/runtime.js` | **come**: timeline GSAP nel browser, legge il piano (nessun orologio, nessun caso) |
| `lib/audio.mjs` | voce + effetti sonori + musica opzionale, loudnorm a due passaggi, mux |
| `config/explainer.json` + `lib/config.mjs` | **configurazione unica** (voce, soglie, durata, livello audio, rubriche), validata e congelata |
| `lib/qa.mjs` | controlli bloccanti (funzioni pure + esecuzione su file) |
| `lib/dom-qa.mjs` | controlli sul DOM in un browser headless: numeri animati = copione, titolo della copertina intero; scatta la copertina |
| `tools/make-sfx.mjs` | genera gli effetti sonori originali (sintesi da codice) in `assets/sfx/` |
| `tools/gen-font-metrics.py` | metriche dei font per l'auto-fit (`lib/font-metrics.json`) |
| `tools/contact-sheet.mjs` | mosaico dei fotogrammi per la revisione a occhio |

Il video si renderizza **muto** e l'audio si applica con ffmpeg: il renderer di
HyperFrames alza l'audio di circa 3 dB; così il livello si misura sull'MP4 finale.

## Controlli bloccanti

Durata 25-59 s (le storie accettano al massimo 60 s); 1080×1920, 30 fps, H.264/AAC, faststart; −14 LUFS ±1 e true peak
≤ −1 dBTP sull'MP4 finale; `hyperframes check` senza errori; nessun fotogramma
nero/uniforme > 0,3 s; ritrascrizione ≥ 90% delle parole (saltata col provider
`fixture`, che è un segnale e non parlato); nella zona card mai più di 1,8 s senza
variazione visibile (misurata sui pixel: ≥ 0,25% dei punti del riquadro cambia di
≥ 24/255 rispetto all'ultima variazione) e mai una card vuota > 0,3 s; lampeggi
≤ 3 al secondo; proporzioni dei grafici calcolate dal dato; **gancio**: nei primi 6 s la
card non resta ferma più di 1,0 s (stessa soglia di pixel, nessun «shine» nel gancio);
peso del file finale < 12 MB (il video si ricodifica una volta con CRF e tetto di bitrate
ricavato dalla durata).

## Gancio, classifica, varietà

- **Gancio**: il titolo entra parola per parola agganciato alla voce (mai più di 1,3 s fra
  una parola e l'altra), la card «sbatte» dentro con uno zoom nel primo secondo e sotto il
  titolo gira un oggetto animato. `show.motif` è opzionale; se manca si sceglie dal `kind`
  (`border` → `queue`, `job` → `jobs`, `article` → `money` se si parla di soldi, `question`
  se il titolo è una domanda, altrimenti `document`). Con `options` (quiz) non c'è l'oggetto.
- **Classifica**: ogni posto compare quando la voce lo nomina («quinto»…«primo», poi il
  numero, poi le parole del titolo), dal 5 all'1; la riga attiva è evidenziata e le altre
  attenuate; il primo posto arriva per ultimo con la corona. Può stare in una scena sola
  (la voce può avere fino a 80 parole) oppure in più scene consecutive: i `rank` sono
  quelli della classifica intera (5-4 | 3-2 | 1), dal più basso al primo; i posti già
  svelati restano in lista e quelli ancora da dire sono segnaposto tratteggiati.
- **Varietà**: stagione dal giorno del copione (dic-feb inverno con neve sui monti), meteo
  (sereno, nuvoloso, pioggia, nebbia, neve), ora di partenza (alba, giorno, tramonto; si
  finisce sempre di notte), colore delle auto e ordine delle transizioni vengono dal
  seme (`id`): stesso copione, stesso video.
- **Nessun marchio di terzi**: il treno ha la livrea del sito (viola, «frontaliereticino.ch»);
  nella scena «segui» c'è il logo vero del sito (`public/assets/logo.svg`).

## Attaccare una voce vera

Un provider è un file `lib/tts-providers/<nome>.mjs` con
`export default async function synthesize(segments, { voiceId, outDir, env })` che
restituisce `{ wavPath, durationMs, words?, provider, voice }`. Poi
`SOCIAL_EXPLAINER_VOICE_PROVIDER=<nome>`. Dettagli in testa a `lib/tts.mjs`.

## Licenze

Font Space Grotesk e Inter: OFL (testi in `assets/fonts/`). GSAP 3.15.0: licenza
standard «no charge» (`assets/vendor/GSAP-LICENSE.txt`). Effetti sonori: originali,
generati da `tools/make-sfx.mjs`. Nessuna musica inclusa.

## Configurazione e tracciabilità

Tutto ciò che si regola sta in `config/explainer.json`; `lib/config.mjs` lo valida e lo
congela all'avvio (il kit non parte con una configurazione non valida). Contiene `voice`
(`provider`, `voiceId`, `direction` con versione e parametri di regia: per ora segnaposto),
`checks` (durata, loudness, soglie di staticità/gancio/ASR/lampeggi, peso massimo) e
`rubrics` (per `border`/`job`/`article`: `theme`, `foreground` `road|work|station`,
`motif` o `null` per sceglierlo dal testo). Ogni soglia ha un limite oltre il quale la
configurazione è rifiutata e le chiavi sconosciute non sono ammesse: si può irrigidire un
controllo, non saltarlo. Remote Config governa solo gli interruttori
(`SOCIAL_EXPLAINER_MODE`, `SOCIAL_EXPLAINER_VOICE_PROVIDER`).

`buildExplainer` restituisce, oltre al file: `kitVersion` (`<versione>+<hash breve della
configurazione>`), `voiceId`, `voiceDirection` `{version, style}`, `hookMotif`, `hookType`
(`titolo` o `quiz`) e `checksSummary` `{ok, total, blockingFailed[], advisoryFailed[]}`,
per coda e ledger. Gli stessi campi sono nel `<id>-qa.json`.

**I numeri sono sempre quelli del copione.** La voce serve solo per il *quando*: il valore
finale mostrato è `show.value` formattato (`64000` → «64.000», `5.3` → «5,3»), mai la cifra
riconosciuta dalla voce. I contatori sono sequenze di `<span>` mostrati/nascosti (mai
`textContent` in un tween: GSAP leggerebbe «64.000» come 64). Il controllo bloccante di
`lib/dom-qa.mjs` legge a fine scena il testo visibile di ogni elemento `data-qa-final`
(number, compare, percent, date) e lo confronta con il valore atteso.

**La copertina** è uno scatto dedicato della composizione (non un fotogramma del video):
a fine entrata del titolo e a motivo animato nel suo stato migliore, senza sottotitoli né
riga fonte. Controllo bloccante: tutte le parole del titolo presenti, opache, dentro la card
e dentro l'area centrale 3:4 (1080×1440, `y` 240-1680) della griglia del profilo.

## Estendere il kit

- **Una scena nuova**: aggiungi il tipo in `lib/script-schema.mjs` (lunghezze in `LIMITS`,
  validatore in `SHOW_VALIDATORS`), `markup(show, ctx)` e `plan(show, ctx)` in `lib/scenes.mjs`
  (il piano ancora gli eventi alle parole con `ctx.cue/find`), il `B.<tipo>` in
  `assets/runtime.js`; ogni numero che si anima porta `data-qa-final` col valore formattato
  dal copione. Poi un esempio in `examples/` e un test in `tests/social-explainer-kit.test.ts`.
- **Un tema del gancio** (oggetto animato): in `lib/motifs.mjs` aggiungi il nome a `MOTIFS`,
  `motifMarkup` (HTML/SVG dentro il palco) e `motifSchedule` (tempi e suoni assoluti); in
  `assets/runtime.js` l'animatore `M.<nome>`; il nome va anche in `MOTIF_NAMES` di
  `lib/config.mjs`. Regola del gancio: almeno un evento maggiore ogni 1,5 s nei primi 6 s.
- **Una rubrica**: aggiungi la `kind` a `KINDS` (schema) e a `KIND_NAMES` (`lib/config.mjs`),
  la voce in `rubrics` di `config/explainer.json` (tema, primo piano, motivo) e, se serve un
  primo piano nuovo, la funzione in `lib/scenery.mjs` (vedi `roadForeground`,
  `workForeground`, `stationForeground`) e il ramo in `assets/runtime.js`.
- **Una voce**: un file `lib/tts-providers/<nome>.mjs` (vedi sopra), poi `voice.provider` /
  `voice.voiceId` / `voice.direction` in `config/explainer.json` (o l'interruttore
  `SOCIAL_EXPLAINER_VOICE_PROVIDER`). La versione della regia in `direction.version` finisce
  in `voiceDirection` di ogni video, per confrontare le voci.
