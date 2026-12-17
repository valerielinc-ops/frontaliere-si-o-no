# Esperimento creativo video TikTok

> **Sospeso con `SOCIAL_EXPLAINER_MODE=live`** (decisione del proprietario,
> 17-12-2026). Quando la modalità è `live` i video parlati dell'explainer
> (`explainer-v1`, `.agents/skills/social-explainer/SKILL.md`) sostituiscono i
> post a slide su TikTok: i bracci a slide qui sotto non vengono più assegnati
> (`resolveTikTokVideoCreativeVariant` restituisce il controllo) e il formato
> `answer-voice-v1` non esce dal poster (`isTikTokAnswerFormatAssigned` è sempre
> falso: la sua voce è ritirata e l'unico percorso con la voce è il kit in
> `scripts/social-video`). Con `off` o `dry` l'esperimento torna com'era. Le
> misure già raccolte restano valide; nessun nuovo esperimento fuori da Firebase.

## Ipotesi

Un contenuto verticale con movimento visivo, ritmo e una gerarchia più simile
a un breve video editoriale trattiene più attenzione delle stesse informazioni
mostrate come slide statiche in dissolvenza.

## Bracci

| Braccio | Variante | Cosa cambia | Cosa resta uguale |
|---|---|---|---|
| Controllo | `carousel-crossfade-v1` | Video verticale dalle slide esistenti, dissolvenza | ranking, caption, durata nominale, account, cadenza |
| Trattamento | `motion-graphic-v1` | Card flottante, movimento di sfondo, barra di avanzamento e transizioni wipe | ranking, caption, asset informativi, account, cadenza |
| Nuovo formato A | `hook-3-slides-v1` | Copertina + primi due risultati, ritmo rapido e dissolvenze brevi | stessi dati, account, cadenza |
| Nuovo formato B | `single-stat-v1` | Solo il risultato #1 su uno stage verticale con movimento leggero | stesso risultato #1, account, cadenza |

Il trattamento non introduce musica scaricata: l'audio nativo TikTok è un
esperimento separato. Entrambi gli id sono registrati nel ledger, così il
risultato può essere segmentato anche per `native-sound=control/treatment`.

| Risposta a voce | `answer-voice-v1` | Una domanda dalla FAQ dell'articolo, voce e stesso testo a schermo, caption con la domanda in prima riga | account, cadenza; il testo è quello pubblicato sul sito |

### Perché la risposta a voce (misura del 31/10/2026)

Su 15 video nostri la mediana è 245 visualizzazioni, con 0 condivisioni, 0
salvataggi, 0 commenti e 0% di traffico da ricerca. I 61 video che compaiono
nella ricerca TikTok per «frontalieri», «frontaliere svizzera», «lavorare in
svizzera», «stipendio svizzera» e «tasse frontalieri» hanno mediana 79.300
visualizzazioni, 55 secondi, 0,41% di salvataggi e 0,33% di condivisioni; nessuno
è una presentazione di foto. Anche 25 account sotto i 10.000 follower arrivano
a una mediana di 33.300. Il confronto mostra i migliori risultati, non la media
del settore: è un'indicazione di formato, non una previsione di visualizzazioni.

## Assegnazione e sicurezza

- `TIKTOK_ANSWER_FORMAT_ROLLOUT_PERCENT` assegna il formato a voce con un hash
  separato; i post fuori quota restano nell'esperimento a slide.
- Firebase Remote Config controlla modalità, percentuale del pool non-controllo
  e quota dei due nuovi formati.
- La configurazione consigliata è `experiment` + `40` + `50`: circa 60% di
  controllo, 20% motion graphic, 10% hook rapido e 10% spotlight. Le quote
  sono attese su molti post, non garantite su una singola settimana.
- L'assegnazione è deterministica sull'id della coda e non cambia ai retry.
- Il default locale è sempre il controllo.
- Se ffmpeg o ffprobe non producono un MP4 verticale verificabile, il post
  viene saltato: non viene pubblicata una variante diversa senza tracciarla.
- Il robot continua a usare il profilo Chrome già autenticato e la cadenza
  esistente; non servono passaggi manuali.

## Misurazione

Per ogni pubblicazione confrontare, separando anche il tipo `article`/`job`/`border`:

1. visualizzazioni;
2. tempo medio di visione e percentuale di completamento, quando esposti da
   TikTok Studio;
3. like, commenti e condivisioni;
4. sessioni e pagine viste attribuite ai link UTM TikTok in GA4.

Il ledger contiene `creativeVariant`, `creativeLabel` e `creativeFormat`; anche
`utm_content` include la variante (`<variante>--<slug>`), così GA4 conserva il
legame tra sessioni, pagine viste e conversioni. Il journal del Mac conserva
anche la variante effettivamente portata al bottone o pubblicata. Non si
dichiara un vincitore con un solo post: la prima lettura è descrittiva, e una
decisione richiede almeno tre osservazioni comparabili per braccio e una
finestra di almeno sette giorni.

## Distribuzione

Il video è l'asset principale; da ogni video si possono ricavare in seguito
un fermo immagine, una caption breve e una ripubblicazione coerente. TikTok
resta il canale di scoperta: il link in bio e gli UTM riportano il traffico
verso il sito, che conserva l'audience.
