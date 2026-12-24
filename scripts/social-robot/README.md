# Robot social (Instagram e TikTok)

Il proprietario ha scelto il publisher web già autenticato per Instagram e
l'uploader browser già adottato per TikTok. I poster giornalieri generano le
code; il robot del Mac agenti le pubblica dal profilo persistente del browser.
La decisione è salvata in `DECISIONS.md` e usa flag Remote Config separati:
`SOCIAL_ROBOT_INSTAGRAM_BROWSER_PUBLISHING_OWNER_APPROVED` e
`SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED`. È un'autorizzazione
del proprietario per questi percorsi web e non dichiara l'approvazione dei
rispettivi API di pubblicazione.

Instagram Reels usano il publisher web owner-approved e passano dal robot.
Insights e Community mantengono i propri flag Meta distinti. Per
TikTok, il workflow giornaliero/settimanale prepara video MP4 e accoda i post
per l'uploader browser; non legge token e non invoca il Content Posting API.

## Come funziona

1. Il poster Instagram (`scripts/post-to-instagram.mjs`, workflow
   `instagram-daily-broadcast.yml`) sceglie il carosello, genera le slide,
   le carica sulla CDN e, solo se la pubblicazione browser è autorizzata,
   mette il post pronto in `data/<canale>-queue.json` su `main`
   (`scripts/lib/social-publish-queue.mjs`). Il workflow TikTok
   `tiktok-daily-broadcast.yml` usa `post-to-tiktok.mjs` per preparare video MP4
   e metterli nella stessa coda TikTok. Il workflow schedulato
   `instagram-reel-experiment.yml` usa `scripts/post-to-instagram-reel.mjs` per
   generare cover e MP4 e mettere i Reel nella stessa coda del publisher web.
2. Il robot (`run.mjs`) legge da `origin/main` le code di entrambi i canali e
   pubblica i caroselli e i Reel Instagram, oltre ai video TikTok, dalla pagina
   web della piattaforma.
3. Solo dopo aver **visto la conferma** del carosello nella pagina,
   lancia `social-robot-confirm.yml`, che sposta il post dalla coda al ledger
   `data/<canale>-posted.json`. Un clic senza conferma visibile — o seguito da
   qualunque errore, anche una verifica o un muro di login — resta
   `unconfirmed`: il robot non lo ripubblica, apre una issue `needs-human` e
   **si ferma su quella piattaforma** finché un umano non risolve la riga.
   Non preme nemmeno un post successivo che ripete gli stessi articoli di un
   clic non ancora arrivato nel ledger. Dashboard Insights e community via
   browser vengono eseguiti solo se i rispettivi flag Meta sono attivi; in
   alternativa il community worker usa soltanto il Graph API esplicitamente
   selezionato.

Un esito browser ambiguo resta `unconfirmed`: il robot non ripete l'invio,
controlla prima la pagina dei post e registra nel ledger soltanto una conferma
visibile. La cadenza e i cap giornalieri esistenti continuano a valere per
entrambi i canali; un run del poster può indicare che un post è stato messo in
coda, non che la piattaforma l'abbia pubblicato.

Risolvere a mano un `unconfirmed` (nel journal
`~/Library/Application Support/frontaliere/social-robot/journal.json`):
se il post è online, registrarlo con `gh workflow run social-robot-confirm.yml`
(il ledger ne contiene allora l'id e il blocco cade da solo); se non lo è,
aggiungere `"resolvedAt": "<ora ISO>"` alla riga, o cancellarla.
Questo è solo il recupero di un errore del browser, non un passaggio della
gestione ordinaria dei contenuti.

## Video explainer (sostituiscono caroselli e Reel)

Con `SOCIAL_EXPLAINER_MODE=live` (Remote Config, `off` | `dry` | `live`, default
`off`) il workflow `social-explainer-video.yml` costruisce **una volta** il video
di ogni contenuto (`scripts/post-social-explainer.mjs`, kit video in
`scripts/social-video/`) e lo mette in coda su **entrambe** le piattaforme con la
stessa voce `article-<giorno>` / `job-<giorno>` / `border-<lunedì>` dei caroselli:
Instagram lo pubblica come Reel (la voce ha `video`, quindi `instagramFlow` sceglie
già il flusso Reel), TikTok come MP4. La variante creativa è `explainer-v1` nel
ledger e nei metadati del video.

- **Cadenza identica a oggi**: lunedì border + article, gli altri giorni article +
  job; al massimo 2 post al giorno per piattaforma, 1 per finestra (i cap di
  `lib/cadence.mjs` non cambiano). I tre workflow vecchi
  (`instagram-daily-broadcast`, `tiktok-daily-broadcast`,
  `instagram-reel-experiment`) in `live` escono sui loro cron senza mettere nulla in
  coda; un dispatch a mano non viene silenziato. Ritorno indietro: `off`.
- **Nessun ripiego sulle slide**: se un video non si costruisce il run fallisce,
  si apre (una sola, deduplicata) la issue «Robot social: video explainer non
  generato» e il passaggio di recupero del workflow riprova. Non c'è approvazione a
  mano.
- **Etichetta «contenuto generato con IA»**: per le sole voci `explainer-v1`
  `ensureAiLabel` (`lib/flows.mjs`) la attiva prima del click di pubblicazione —
  TikTok Studio (sotto «Mostra altro», con la conferma «Attiva») e, dove l'account
  la offre, Instagram («Impostazioni avanzate»). L'esito (`on`, `already-on`,
  `missing`) va nell'evidenza (`ai-label=...`) e nel journal (`aiLabel`). Se su
  TikTok il controllo non c'è o non si accende, il flusso si ferma **prima** di
  premere (`ai-label-missing`, nessun `unconfirmed`, nessuna pausa della
  piattaforma, issue deduplicata): la voce viene ritentata a ogni finestra finché
  scade (36 h). Su Instagram l'assenza del controllo non blocca e viene
  registrata. `SOCIAL_ROBOT_AI_LABEL_REQUIRED=false|true` nell'ambiente del robot
  cambia il default di entrambe (decisione del proprietario: pubblicare senza
  etichetta ha un costo di policy).
- Nessun suono di tendenza sui video parlati (`explainer-v1` è tra i creativi
  «parlati» di `flows.mjs`).

## Storie Instagram (`SOCIAL_STORY_MODE`)

Decisione del proprietario del 17-12-2026: ogni video parlato esce come post/Reel
**e** come storia Instagram. Con `SOCIAL_STORY_MODE` (Remote Config, `off` | `dry` |
`live`, default `off`, l'unico interruttore) il robot, subito dopo il Reel dello
stesso contenuto e nella stessa finestra, apre **Meta Business Suite**
(`business.facebook.com/latest/story_composer/`, stesso profilo del robot) e
pubblica la storia (`lib/instagram-story.mjs`).

- **Perché Business Suite**: ricognizione dal vivo del 17-12-2026. instagram.com
  da desktop non ha «Storia» nel menu Crea; da mobile accetta solo immagini
  (`image/avif,image/jpeg,image/png`: un MP4 viene ignorato in silenzio) e nessun
  foglio di condivisione offre «aggiungi alla storia». Il compositore di Business
  Suite accetta `video/*` fino a circa 60 s (53 s accettato, 62 s «Video is too
  long»).
- **TikTok non ha storie** sul web, in nessun percorso: niente emulatore, niente
  aggiramenti. TikTok riceve solo il post.
- **Solo Instagram**: «Share to» parte con la Pagina Facebook **e** Instagram
  selezionati (e su Facebook il limite è 30 s). Il flusso toglie la Pagina, rilegge
  lo stato e non preme se non resta selezionato **solo** `frontaliereticino`
  (`story-selection`); mai una storia Facebook.
- **Interruttore «Allow your story to be shared as a reel to Facebook»**: tre
  esiti, mai un valore di comodo. *Spento* → prosegue. *Acceso* → lo spegne con un
  clic, **lo rilegge** e prosegue solo se la seconda lettura dice spento. *Assente*
  (nelle dieci catture del 17-12-2026 il controllo c'era sempre, anche con la sola
  Instagram selezionata: se manca, la pagina è cambiata), *non leggibile* (la
  lettura fallisce, un controllo senza stato) o *ancora acceso* → il flusso si
  ferma **prima** di Share, senza premere nulla, scarta la bozza («Cancel») e
  registra `story-facebook-option` (riga `error`, **non** `unconfirmed`: non è
  stato pubblicato nulla, la storia è ritentata al giro dopo, entro 24 ore e al
  massimo 3 volte). La stessa regola vale per le altre letture che escludono un
  rischio (verdetto «too long», rifiuto del file, scheda Facebook, elenco dei
  dialoghi, attributo `accept` del campo di caricamento): se la lettura *fallisce*
  è `story-read-failed`, non «niente da segnalare».
- **Etichetta IA**: il kit rispetta `SOCIAL_AI_LABEL_MODE` (default `on`), con la riga sempre presente per Supertonic. Attiva `off` dopo la verifica del supporto del robot. Nel compositore della storia non esiste un interruttore IA. La dichiarazione è scritta nel video
  (il kit) e la voce di coda deve avere `aiDisclosureInVideo: true` (campo della voce, dalla traccia del kit); in `live`
  il flusso rifiuta il video senza (`ai-disclosure-missing`, prima di aprire il
  browser).
- **`dry`**: arriva fino a «Share», screenshot `ready-to-publish`, poi «Cancel»
  (nessuna bozza); in `dry` prova i soli video del kit (traccia `video.explainer`,
  anche se la voce di coda non ha ancora `story: true`), mai un Reel legacy
  dell'esperimento che ha un `video` ma non nasce per una storia. **`live`**: preme «Share» **una** volta; conferma solo con una
  prova visibile (un toast, o una storia nuova in
  `latest/posts/active_stories` rispetto all'elenco letto prima). Un clic senza
  prova è `unconfirmed` **solo per il canale storie**: nessun secondo clic, i post
  continuano.
- **Registri**: canale del journal `instagram-story` (riga propria), ledger
  `data/instagram-story-posted.json` (una riga per id di coda, scritta da
  `social-robot-confirm.yml` con `story=true`, stessa coda di concorrenza
  `instagram-daily-broadcast`). Il post non viene mai toccato.
- **Cadenza**: al massimo 2 storie al giorno dal robot, dentro il tetto condiviso
  di 6 (prenotazione Firestore, gruppo `story`); una storia non uscita viene
  ritentata nelle finestre successive per 24 ore (al massimo 3 errori), poi scade;
  una sola issue deduplicata «Robot social: pubblicazione storia Instagram non
  riuscita». Errori senza rimedio (`story-rejected`, `story-too-long`,
  `ai-disclosure-missing`) non vengono ritentati.
- **Se una storia resta `unconfirmed`**: guardare in Business Suite (Contenuti →
  Storie attive). Se c'è, `gh workflow run social-robot-confirm.yml -f channel=instagram -f story=true -f queue_id=<id> -f confirmed_at=<ISO>`;
  se non c'è, aggiungere `resolvedAt` alla riga del journal. Finché la riga resta
  aperta il robot non pubblica altre storie.
- **Prova a secco dal vivo (17-12-2026, Mac agenti, codice di questo ramo)**: il flusso
  carica l'MP4 da 53 s, aspetta «Processing media» (circa 30 s), legge «Share to» (solo
  `frontaliereticino`), controlla che l'interruttore «Share your story as a Facebook
  reel» sia spento, fotografa `ready-to-publish`, preme «Cancel», risponde al dialogo
  reale «Leave Page? Your changes will be lost…» con «Discard Changes» e arriva alla home
  di Business Suite senza bozze; `active_stories` è letto con lo stato vuoto «No activity
  during this date range». Non è stato premuto «Share».
- **Limiti**: ricognizione e selettori sono dell'interfaccia **inglese**; le
  stringhe italiane sono dedotte e provate solo su pagine finte. Dopo «Share» il
  toast e la riga in `active_stories` **non sono mai stati osservati dal vivo**: la
  prima storia `live` può finire `unconfirmed` (e va guardata a mano). Business Suite
  conta 0:55 per un video di 53,3 s: il tetto di 58 s del kit lascia pochissimo
  margine sul limite di circa 60 s. Con la Pagina Facebook selezionata Business Suite
  giudica il video con i 30 s di Facebook («Video is too long»): è per questo che il
  verdetto conta solo dopo che la Pagina è stata tolta. Su `active_stories` compare un
  annuncio modale («The Posts and stories tab is now called Content») che il flusso
  non tocca: si legge la lista da sotto.

## Threads (`SOCIAL_THREADS_WEB_MODE`)

La API di Threads chiede un account Meta for Developers che il progetto non ha, quindi il robot
pubblica da `threads.com` con la sessione del suo profilo (`@frontaliereticino`).
`SOCIAL_THREADS_WEB_MODE` vale `off` (default), `dry` (compila e scarta) o `live`; se
`SOCIAL_VIDEO_THREADS_MODE` è `live` (publisher via API) questa strada resta spenta.

- Il video è l'explainer in coda per Instagram o TikTok, didascalia accorciata a 500 caratteri.
- Al massimo un post al giorno (Europe/Zurich); lo stato è `threads-web.json` nella cartella del robot.
- «Pubblica» si preme una volta sola: lo stato `pressed` si scrive prima del clic e al giro dopo si
  guarda il profilo, senza ripremere.
- Un errore apre la issue «Robot social: pubblicazione Threads non riuscita» e non cambia l'esito
  degli altri canali.

## Interruttore (Firebase Remote Config)

`SOCIAL_ROBOT_PUBLISHING_MODE` controlla i poster e i click di pubblicazione:

| Valore | Poster Instagram/TikTok | Robot browser |
|---|---|---|
| `off` | non crea code web | non pubblica |
| `dry` (default: assente, vuoto o sconosciuto) | può preparare le code con il flag owner | preview, nessun click di pubblicazione |
| `live` | accoda i post usando i flag owner | pubblica le code solo per i canali autorizzati |

`SOCIAL_ROBOT_MODE` resta separato e controlla le altre attività del robot,
come Community e Insights. Attivare la pubblicazione non cambia quel valore.

I due flag owner autorizzano il publisher web per i canali scelti. I flag
`META_INSTAGRAM_BROWSER_INSIGHTS_APPROVED` e
`META_INSTAGRAM_BROWSER_COMMUNITY_APPROVED` sono separati e controllano solo
quelle funzionalità. `SOCIAL_ROBOT_INSIGHTS_SOURCE` seleziona ancora `browser`,
`graph` oppure `off`; Insights browser resta bloccato senza il relativo flag.

I valori sono tutti più corti di sei caratteri: il loader di Remote Config non
li maschera nei log di CI.

### Meta Insights e decisioni autonome

Il worker legge dal Professional Dashboard autenticato due finestre per ogni
post eleggibile: 24 ore per la diagnosi dell’hook e 72 ore per la decisione.
Le righe vengono salvate nella collezione privata Firestore
`social_native_insights/current`. Il workflow `instagram-insights-snapshot.yml`
esporta i dati solo in `$RUNNER_TEMP`, stampa uno scorecard descrittivo e mostra
candidati. `scripts/instagram-insights-decision.mjs` è un reporter legacy: il
gate `AUTONOMOUS_PROMOTION_PROTOCOL_READY=false` mantiene chiuse le scritture
Remote Config anche quando riceve `--apply`. Le vecchie soglie di 3
osservazioni, 15%/0,5 punti percentuali e 20% di esplorazione non sono policy
di promozione attiva.

Il motore autorevole per gli esperimenti sociali è il protocollo a campione
fisso schema v4 di `scripts/social-copy/experiment-protocol.mjs`, invocato dal
workflow `social-native-insights.yml` dopo la raccolta. Congela registrazioni,
valuta solo righe esatte e aggiorna la mappa Firebase soltanto quando campione,
copertura, guardrail e policy qualificano. Finché i grant e i campioni reali
non passano quei gate, i candidati restano descrittivi e l'assegnazione resta
deterministica. Il dettaglio del protocollo è in
`docs/social-ai-automation.md#learning-cadence-and-data-freshness`.

La configurazione `SOCIAL_ROBOT_INSIGHTS_SOURCE=browser` è solo una selezione:
il Dashboard reader resta spento finché
`META_INSTAGRAM_BROWSER_INSIGHTS_APPROVED` non è esattamente `true`. Graph API
è separata e richiede i grant documentati. Un esito browser vuoto, incompleto o
ambiguo resta non misurato: non viene convertito in zero e non abilita un
vincitore.

### Esperimento audio TikTok (archiviato)

La descrizione seguente è storica e non è operativa; l'esperimento audio è
archiviato e non rientra nella cadenza di pubblicazione attuale.

Storicamente il robot apriva l’editor nativo `Suoni` di TikTok Studio e
selezionava audio dalla scheda `Per te`.

| Parametro Firebase | Valori | Default locale |
|---|---|---|
| `TIKTOK_MUSIC_MODE` | `off` / `trend` | `off` |
| `TIKTOK_MUSIC_ROLLOUT_PERCENT` | `0`–`100` | `0` |

L’assegnazione è deterministica sull’id della coda: un retry resta nello stesso
braccio. Il journal locale conserva variante e descrizione del suono scelto,
mentre l’evidence di conferma la porta anche nel ledger. Se la libreria nativa
non espone una card selezionabile, il trattamento si ferma prima di premere
`Pubblica` e salva screenshot/HTML: non pubblica in silenzio una variante
diversa.

### Formato TikTok «Risposta a voce» (archiviato)

Il formato e i relativi parametri sono conservati per riferimento; non
alimentano alcuna pubblicazione automatica. La descrizione qui sotto è storica.

`answer-voice-v1` risponde a una sola domanda presa dalla FAQ di un articolo
pubblicato: testo verificato mostrato a schermo, caption con la domanda in prima
riga. Il testo non viene riscritto e non viene sintetizzata alcuna voce. Il robot
non applica suoni di tendenza a questi video.

| Parametro Firebase | Valori | Default locale |
|---|---|---|
| `TIKTOK_ANSWER_FORMAT_ROLLOUT_PERCENT` | `0`–`100` | `0` |

Vale per i post `article`. Senza una FAQ adatta o con la voce non disponibile,
il post torna al formato a slide e il ledger registra quello reale.

### Esperimento video TikTok (archiviato)

Il formato e i relativi parametri sono conservati per riferimento; non
alimentano alcuna pubblicazione automatica. La descrizione qui sotto è storica.

I video TikTok hanno ora un secondo test indipendente dall'audio nativo. Il
controllo resta il video composto dalle slide con dissolvenza; il pool di test
può usare una motion graphic verticale, un hook rapido di tre slide oppure uno
spotlight sulla statistica #1. Il renderer è deterministico e non scarica
filmati o musica esterna.

| Parametro Firebase | Valori | Default locale |
|---|---|---|
| `TIKTOK_VIDEO_CREATIVE_MODE` | `off` / `motion` / `experiment` | `off` |
| `TIKTOK_VIDEO_CREATIVE_ROLLOUT_PERCENT` | `0`–`100` non-control pool | `0` |
| `TIKTOK_VIDEO_CREATIVE_NEW_FORMAT_ROLLOUT_PERCENT` | `0`–`100` share of that pool | `0` |

L'assegnazione usa l'id della coda in uno spazio hash separato da quello
dell'audio: un retry resta nello stesso braccio e i due esperimenti possono
essere letti separatamente. La variante finisce sia nel journal locale del Mac
sia nelle righe del ledger TikTok (`creativeVariant`, `creativeLabel`,
`creativeFormat`). Per il piano e la regola di lettura dei risultati vedere
`docs/tiktok-video-creative-experiment.md`.

## Comandi (sul Mac host agenti, dal checkout del sito)

```bash
# Una volta: il proprietario fa il login nel profilo, poi chiude la finestra.
node scripts/social-robot/run.mjs --login

# Prova a secco (default): fino al bottone di pubblicazione, con screenshot.
node scripts/social-robot/run.mjs --dry-run --platform=instagram

# Pubblicazione: preme solo se Remote Config dice `live`.
node scripts/social-robot/run.mjs --publish --platform=instagram

# Anteprima testuale TikTok: non prepara o carica un contenuto multimediale.
node scripts/post-to-tiktok.mjs --dry-run --only=article

# Preview del prossimo Reel (non carica e non accoda nulla).
npx tsx scripts/post-to-instagram-reel.mjs --dry-run --kind=article

# Il workflow instagram-reel-experiment.yml prepara i Reel e li accoda al
# publisher web quando il flag owner Instagram è attivo.

# Launch agent: due finestre al giorno (default 11:30 e 18:30 ora locale,
# SR_WINDOWS="HH:MM HH:MM" per cambiarle), più fino a 20 minuti casuali.
bash scripts/social-robot/launchd.sh install
bash scripts/social-robot/launchd.sh status
bash scripts/social-robot/launchd.sh uninstall
```

### Rinnovo del token LinkedIn

`SOCIAL_TOKEN_REAUTH_MODE` controlla il rinnovo OAuth del token membro. Il valore
assente o `off` lascia il flusso spento; `dry` verifica il token esistente e la
finestra di rinnovo senza aprire il browser o scrivere Remote Config; `live`
avvia il consenso nel profilo del proprietario quando il token scade entro 14
giorni. Il nuovo grant deve contenere esattamente `openid profile w_member_social`
(LinkedIn rifiuta `openid` senza `profile`) e il
`sub` di `/v2/userinfo` deve corrispondere a `LINKEDIN_MEMBER_URN` prima che il
token e la scadenza vengano salvati con ETag. Il rinnovo ha un tentativo al
giorno.

```bash
# Controllo manuale: --force salta la finestra dei 14 giorni, non il flag o il limite giornaliero.
node scripts/social-robot/run.mjs --reauth linkedin [--force]

# Accesso manuale al profilo LinkedIn.
node scripts/social-robot/run.mjs --login-linkedin

# LaunchAgent on demand; install-login stampa il comando kickstart da usare.
bash scripts/social-robot/launchd.sh install-login
bash scripts/social-robot/launchd.sh uninstall-login
```

Il launch agent non esegue il working tree del checkout (che può essere su un
altro ramo): a ogni finestra estrae i file del robot da `origin/main` in uno
snapshot nella cartella di stato e usa i `node_modules` del checkout. Serve una
sessione grafica aperta sul Mac: il browser non è headless.

## Cadenza (`lib/cadence.mjs`)

- al massimo 2 post al giorno per piattaforma, 1 per finestra;
- il limite giornaliero somma i post confermati nel ledger remoto e i pressi locali
  non ancora presenti lì, raggruppando i caroselli per media ID;
- gli slot Reel sono coordinati con il broadcast giornaliero, per
  restare entro due pubblicazioni Instagram nei giorni schedulati;
- 1,2-4,5 s fra un'azione e l'altra, digitazione carattere per carattere;
- 1,5-6 minuti fra i contenuti Instagram nella stessa finestra;
- dopo un muro di login o una verifica: piattaforma in pausa 12 ore;
- dopo un clic senza conferma: piattaforma ferma finché un umano non risolve;
- nel launch agent (`--jitter`) una sola prova a secco per post in coda, non
  una per finestra; a mano `--dry-run` la ripete sempre;
- i Reel hanno slot schedulati il lunedì e il venerdì; seguono lo stesso tetto
  di 2 post Instagram al giorno;
- una conferma inviata che dopo 2 ore non è ancora nel ledger viene rinviata
  alla finestra successiva (fino a 7 giorni dal clic).

## Dove guardare

| Cosa | Dove |
|---|---|
| Log | `~/Library/Logs/frontaliere/social-robot.log` |
| Profilo, journal, diagnosi | `~/Library/Application Support/frontaliere/social-robot/` |
| Screenshot e HTML di un errore o di una prova a secco | `.../social-robot/diagnostics/<ora>-<canale>-<id>/` |
| Errori | issue «Robot social: pubblicazione Instagram non riuscita» (deduplicata) |

Per ogni voce Instagram con metadati creativi, il log contiene anche una riga
`🧭 Instagram engagement` con l'hook, il loop e le finestre automatiche entro
24/48/72 ore. Lo stato del worker è locale in
`.../social-robot/instagram-community-state.json`: conserva hash degli ID,
timestamp e classi d'esito limitate; non salva testo di commenti, username o
messaggi. I conteggi settimanali aggregati e le latenze sono salvati solo nel
documento Firestore privato `social_native_insights/current`.

Il worker Graph invia un DM solo come risposta a una conversazione avviata
dall’utente e solo quando il Graph API fornisce un timestamp entro la finestra
automatica di 24 ore. Business Suite resta in sola lettura perché non espone in
modo affidabile chi ha scritto l'ultimo messaggio o quando. Graph risponde solo
a ringraziamenti/scelte brevi e semplici
richieste di link. Domande complesse, dati personali o richieste non coperte da
una fonte verificata restano da gestire da una persona; non fa outreach a
freddo. Le Stories sono follow-up visuali statici: il worker non finge di poter
creare sticker interattivi non esposti dal Content Publishing API.

Nessuna credenziale passa dal repository: la sessione web resta solo nel
profilo del browser sul Mac. Il Graph token opzionale, quando il fallback è
stato scelto esplicitamente, viene caricato in memoria da Firebase Remote
Config durante la finestra del launch agent.

## Test

- `tests/social-robot.test.ts`: scelta dalla coda, cadenza e tetto giornaliero,
  marcatura solo dopo la conferma, issue su errore, interruttore, plist.
- `tests/instagram-reel.test.ts`: tre trattamenti, card verticali, metadati e
  coda MP4.
- `tests/social-explainer-*.test.ts`: copioni (article/job/border), validatore dei
  fatti, interruttore e workflow vecchi, coda e ledger, passaggio di recupero.
- `tests/social-robot-story.test.ts`: storie (tetto, idempotenza, rifiuto senza
  dichiarazione IA, Pagina Facebook selezionata, recupero entro 24 ore, conferma).
- `node scripts/social-robot/robot-e2e.mjs` (workflow `social-robot-e2e.yml`):
  i flussi Playwright, inclusi dry-run e publish simulato del Reel, su pagine
  locali che imitano Instagram e TikTok, inclusa l'etichetta IA dei video explainer
  (presente, dietro «Mostra altro», con conferma, già attiva, assente, bloccata).
  Le storie (`story-e2e.mjs`) girano su pagine che imitano Business Suite: selezione
  solo Instagram riletta dopo aver tolto la Pagina, prova con toast o con la lista
  delle storie attive, clic senza prova, «too long», video senza dichiarazione IA,
  muro di login, dialoghi sconosciuti, inglese e italiano, e un `runRobot` con post
  e storia nella stessa corsa.
