# Kit dei video explainer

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

Variabili: `SOCIAL_EXPLAINER_VOICE_PROVIDER` (default `voice.provider` della configurazione, oggi `supertonic`; `fixture` solo per prove e anteprime),
`HYPERFRAMES_BIN` (percorso della CLI, altrimenti `node_modules/.bin`, altrimenti
`npx hyperframes@0.10.46`), `SOCIAL_EXPLAINER_WORKERS`, `FFMPEG_BIN`, `FFPROBE_BIN`.
La telemetria di HyperFrames è sempre spenta (`HYPERFRAMES_NO_TELEMETRY=1`, `DO_NOT_TRACK=1`).

Per il formato orizzontale usa `format: 'landscape'` oppure `--format=landscape`.
Il kit produce 1920×1080 a 30 fps, con controllo dell’area sicura e del peso
(MP4 < 8 MB, JPEG < 200 KB), e restituisce anche `captionsPath` per il file
WebVTT ricavato dalle parole allineate. Il formato predefinito è `portrait`.
Il campo facoltativo `language` nel copione seleziona la lingua di Supertonic
e della ritrascrizione Whisper (`it`, `en`, `de`, `fr`). Una scena `number` può
dichiarare `show.spokenValue` con la forma in lettere già presente in `say`.
Il controllo dei numeri confronta la forma esatta in lettere o il corrispondente
valore in cifre. Se manca `outro.show.next`, il video orizzontale mostra la URL
del copione sotto la CTA.

## Come è fatto

| File | Ruolo |
|---|---|
| `lib/script-schema.mjs` | validazione e normalizzazione del copione (forma, lunghezze, 12 tipi di scena) |
| `lib/tts.mjs` | `synthesizeExplainerVoice`: provider intercambiabili (`supertonic` di produzione, `fixture` per le prove) |
| `lib/speech-it.mjs`, `lib/tts-providers/supertonic*` | voce di produzione: testo parlato, regia, motore ONNX (vedi «La voce di produzione») |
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
  L'oggetto si muove fino alla fine del gancio: la slot `jobs` fa il secondo giro solo se ci
  sta, altrimenti dopo la vincita i rulli respirano (`waitPulse`) fino allo stacco.
  Nel quiz (senza oggetto) le parole già entrate del titolo e poi le opzioni pulsano mentre
  aspettano la voce (`waitPulse`), ferme nell'istante della copertina (`hookCoverTime`).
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
`export default async function synthesize(segments, { voiceId, outDir, env, config })` che
restituisce `{ wavPath, durationMs, words?, speech?, provider, voice }`. Poi
`SOCIAL_EXPLAINER_VOICE_PROVIDER=<nome>`. Dettagli in testa a `lib/tts.mjs`.
`speech` (`[{ index, tokens: [{ spoken, shownIndex }] }]`) serve quando la voce dice un testo
diverso da quello mostrato: il kit allinea le parole PARLATE alla trascrizione e riporta i
tempi sulle parole MOSTRATE (`alignSpoken` in `lib/align.mjs`), quindi i sottotitoli restano
con le cifre. I segmenti passati al provider portano anche `type` (`hook`, `outro`…).

## La voce di produzione: Supertonic 3 (M4, «molto espressiva»)

`voice.provider = "supertonic"` in `config/explainer.json`. Supertonic 3 gira in Node con
`onnxruntime-node` (versione esatta nel `package.json` del kit, nessun Python) e non ha
ripieghi: modello mancante o con hash sbagliato, errore del runtime o dell'ASR = eccezione.

- **Testo parlato** (`lib/speech-it.mjs`): numeri («64 mila» → «sessantaquattro mila»,
  `41'834`, `5,3%`), date, orari, franchi, sigle e luoghi difficili, con la mappa verso le
  parole mostrate. Un nome o una sigla da dire a modo si aggiunge a `DEFAULT_LEXICON`.
- **Regia** (`lib/tts-providers/supertonic/direction.mjs`): unità e ruoli (`hook`, `q`, `lead`,
  `key`, `punch`, `cta`, `body`); le unità di al più 3 parole («Terzo:») si uniscono alla
  successiva; velocità per frase al massimo 1,4. Le prese (`takes`) sono deterministiche
  (stesso testo + stessa configurazione = stesso audio) e si sceglie con la trascrizione
  (`lib/asr.mjs`, una sola chiamata) come condizione.
- **Ritmo adattivo**: la voce non corre senza motivo. Il ritmo obiettivo (parole mostrate al
  minuto, pause comprese) è il più lento fra 163 e 172 che tiene il video finito sotto 58 s
  (`wpmRange`, `maxVideoSec`, `videoOverheadSec` = ciò che il kit aggiunge alla voce);
  `targetWpm` numerico lo disattiva. Se nemmeno a 172 entra, la diagnosi lo dice e la
  durata massima del kit blocca il video.
- **Ritrascrizione**: ogni parola attesa vale con la forma MOSTRATA o con quella PARLATA,
  anche fusa o spezzata («SSN» = «esse esse enne», «LAMal» = «la mal», «64» =
  «sessantaquattro»), sia nella scelta delle prese sia nel controllo bloccante sul video
  (`lib/forms-match.mjs`). Soglia 90% invariata, nessuna parola esclusa dal conteggio: una
  parola sbagliata davvero, sigle comprese, abbassa il punteggio. Sigle: `ASL`, `IRPEF`,
  `INPS`, `TILO` come parole; `SSN`, `AVS`, `LPP` sillabate (tabella in
  `tests/social-explainer-voice-forms.test.ts`).
- **Motori di trascrizione** (`lib/asr.mjs`, `lib/asr-checks.mjs`): **Parakeet** (NVIDIA Parakeet TDT 0.6B v3 int8
  via sherpa-onnx) è il motore primario ovunque: scelta delle riprese, allineamento, controllo
  finale e numeri. Sente tutte le frasi in 4-5 s; Whisper small **salta frasi intere** (nella
  prova su Linux ne ha sentite 84 su 133). **Whisper** resta come secondo parere, e solo quando
  Parakeet da solo non arriva al 90% o manca un numero: una parola (o un numero) è ritrovata
  se almeno uno dei due motori l'ha sentita nella sua posizione, cioè in ordine e vicino (±3 s)
  a dove il copione la dice. Soglia invariata, nessuna parola esclusa. Parakeet parte solo
  **senza** `--language` (con la lingua HyperFrames passa a Whisper anche con `--engine
  parakeet`): `transcribeDetailed` legge il motore dalla risposta e, se non è quello chiesto,
  si ferma; «auto» non si usa. Il motore e i tempi finiscono nel QA (`qa.asr`, `qa.voiceAsr`).
  Modelli: `hyperframes models install parakeet` (in CI lo fa il workflow); le dimensioni e gli
  SHA-256 sono in `lib/asr-manifest.json`, verificati prima di salvare la cache.
- **Abbreviazioni col punto** (`lib/abbreviations.mjs`): `St.`, `Dr.`, `Sig.`, `art.`, `ca.`, `ecc.`,
  `n.` (davanti a un numero), `pag.`, `tel.`… non chiudono la frase, né nella voce (pausa e
  intonazione) né nei sottotitoli (niente riga con «St.» da sola) né nella frase di un numero.
  Il parlato le scioglie: mostrato «St. Moritz», detto «San Moritz».
- **Tempi per fase** nel log della costruzione: voce (sintesi, trascrizione delle prese,
  intonazione), allineamento, check, render, audio + controlli DOM in parallelo, controlli sui
  filmati e trascrizione in parallelo.
- **Numeri detti** (`lib/numbers.mjs`, controllo bloccante `numeri parlati = copione`,
  SEPARATO dal 90%): ogni numero del copione deve stare nella trascrizione con lo stesso
  valore, qualunque grafia (`64 mila` = `64.000` = `64000` = `sessantaquattromila`,
  `1,1` = `uno virgola uno`, `80%` = `80 per cento`, `18:00` = `diciotto`) e vicino al punto
  in cui il copione lo dice. Se manca o è diverso il video si ferma, con valore atteso e
  sentito nel messaggio; prima di bocciare la frase che lo contiene si ritrascrive isolata,
  una volta sola. Anche nel 90% un numero è una parola sola, confrontata esatta (`64.000` ≠
  `34.000`). `tools/check-numbers.mjs --work=<cartella work>` rilancia il controllo su un
  video già costruito, o su un audio manomesso (`--audio=`), senza rifare il video.
- **Configurazione**: blocco `voice` di `config/explainer.json` (voce M1–M5/F1–F5, `level`
  `espressiva|molto-espressiva`, `steps`, `takes`, `targetWpm`, `roles`, `pauses`,
  `intonation`…), validato da `lib/config.mjs` all'avvio. `direction.version` deve essere
  quella del motore installato (`supertonic-direction-2`): se la regia cambia si cambia la
  versione e finisce in `voiceDirection` di ogni video (e nell'hash di `kitVersion`).
- **Modello e cache**: `scripts/social-video/.cache/supertonic-3/` (ignorata da git, nella
  cache del workflow). `lib/tts-providers/supertonic/model-manifest.json` fissa revisione
  Hugging Face e SHA-256 + dimensione di ogni file (~400 MB); il primo giro scarica, poi
  nessuna rete. `SUPERTONIC_MODEL_DIR` sposta la cartella, `SUPERTONIC_OFFLINE=1` vieta la
  rete, `SUPERTONIC_THREADS` i thread. La chiave di cache del workflow è l'hash del manifest.
  Nessun peso e nessun eseguibile sta in git.
- **Prova a mano**: `node tools/tts-supertonic.mjs --script <copione.json> --out <cartella>`
  scrive il WAV e le misure (ritmo, F0, tempi) senza montare il video.
- **Prove e anteprime senza modello**: `SOCIAL_EXPLAINER_VOICE_PROVIDER=fixture` (segnale
  sintetico, non parlato; i controlli sul parlato sono segnalati come non eseguiti).
- **Tempi**: la sintesi è su CPU e dipende da `takes`/durata; il numero di prese scende da solo
  oltre `takeBudgetAudioSec`. Misure sul Mac e sul runner Linux: vedi il corpo della PR.

### Licenze della voce (da leggere prima di cambiare uso)

- **Pesi del modello**: BigScience OpenRAIL-M (2022-08-18). Valgono le restrizioni d'uso della
  licenza e l'**obbligo di dichiarare che il contenuto è generato da una macchina**: lo assolve
  `disclosure.aiVoiceText` («Voce generata con IA»), che il kit mostra nel video, non è
  disattivabile ed è verificato dal controllo bloccante sul DOM. Non ridistribuire i pesi.
- **Codice del motore** (derivato dagli esempi Supertone): MIT; la nota di copyright resta in
  testa a `lib/tts-providers/supertonic/engine.mjs`.
- **Praat 7.0.03** (`intonation.engine: "praat"`, predefinito; `"none"` solo per test: la voce
  che esce non è quella approvata): GPL-3. Si usa come **eseguibile separato, non
  distribuito**: `praat-manifest.json` fissa URL ufficiali e SHA-256 (archivio e binario), il
  binario va in `.cache/supertonic-3/praat-7.0.03/`, mai nel repository né in un artifact.
  Il kit lo invoca come processo esterno e non ne include il codice. In CI
  (`GITHUB_ACTIONS`) lo scarica da github.com con verifica dell'hash; **in locale il fetch
  diretto è vietato dalle regole del workspace**: se manca in cache l'errore spiega il
  comando `gh release download v7.0.03 --repo praat/praat.github.io --pattern <file>` (poi
  estrarre in cache, oppure `PRAAT_BIN=/percorso/Praat`). Senza Praat non si produce nessuna
  voce (nessun ripiego). Il verificatore della cache (`tools/verify-model-cache.mjs`) controlla
  modello e Praat.
- **Modelli di trascrizione** (solo per controllare il NOSTRO audio, mai ridistribuiti: si scaricano
  da Hugging Face nella cache di HyperFrames, non entrano nel repository né negli artifact):
  - **Parakeet TDT 0.6B v3**: © NVIDIA, licenza **CC-BY-4.0** (richiede l'attribuzione, qui);
    conversione int8 per sherpa-onnx di csukuangfj (stessa licenza), runtime sherpa-onnx
    (Apache-2.0). Revisione e SHA-256 in `lib/asr-manifest.json`.
  - **Whisper small** (pesi OpenAI e whisper.cpp): MIT.
- `onnxruntime-node` (MIT) scarica a `npm ci` i binari nativi della propria piattaforma:
  `npm ci --prefix scripts/social-video` non va eseguito con `--ignore-scripts`.

## Licenze

`SOCIAL_AI_LABEL_MODE=off` omette la dichiarazione per provider come Cedar. Il default locale è `on`. Supertonic conserva sempre la riga richiesta dalla licenza. Il QA controlla l’assenza del nodo in modalità off per Cedar e testo, opacità e posizione quando la riga è richiesta.

Font Space Grotesk e Inter: OFL (testi in `assets/fonts/`). GSAP 3.15.0: licenza
standard «no charge» (`assets/vendor/GSAP-LICENSE.txt`). Effetti sonori: originali,
generati da `tools/make-sfx.mjs`. Nessuna musica inclusa.

## Configurazione e tracciabilità

Tutto ciò che si regola sta in `config/explainer.json`; `lib/config.mjs` lo valida e lo
congela all'avvio (il kit non parte con una configurazione non valida). Contiene `voice`
(`provider`, `voiceId`, `direction` con versione e parametri di regia, vedi «La voce di produzione»),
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
