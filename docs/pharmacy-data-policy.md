# Policy dati — portale farmacie (#6173)

Policy operativa per perimetro geografico, fonti, provenienza, freschezza,
validazione e pubblicazione della verticale farmacie/farmacie-di-turno.
Questa policy distingue l'esistenza anagrafica di una farmacia dalla sua
apertura attuale: la presenza in un elenco non dimostra che la sede sia aperta
in questo momento, di turno o disponibile per uno specifico servizio.

## Perimetro operativo

Il perimetro dei dati pubblicabili resta limitato a Ticino CH (`CH-TI`) e alle
province italiane `CO/VA/VB`. Il registry delle fonti ha invece una mappa di
ingresso per tutti i 26 cantoni svizzeri: questa estensione geografica serve a
documentare discovery e gap, non ad attivare dati o turni per gli altri cantoni.

| Codice | Area | Paese | Uso previsto |
| --- | --- | --- | --- |
| `CH-TI` | Canton Ticino | Svizzera | Anagrafica e turni quando la fonte cantonale li espone e la verifica è valida |
| `IT-CO` | Provincia di Como | Italia | Anagrafica; eventuale arricchimento pubblico verificato |
| `IT-VA` | Provincia di Varese | Italia | Anagrafica; eventuale arricchimento pubblico verificato |
| `IT-VB` | Provincia del Verbano-Cusio-Ossola | Italia | Anagrafica; eventuale arricchimento pubblico verificato |

`CO`, `VA` e `VB` sono sigle di provincia. Non sono inclusi altri territori
italiani, altre province, le parafarmacie o sedi fuori perimetro, salvo una
decisione documentata che modifichi questa policy.

La matrice delle fonti cantonali, con URL, stato e metodo di accesso, è in
[`docs/data-sources/pharmacy-cantons.md`](data-sources/pharmacy-cantons.md).
Un cantone presente nella matrice non è per questo incluso nel dataset
pubblicabile: finché non esiste un connector/dataset verificato, il suo stato
resta `unverified`.

Il filtro territoriale usa i campi di paese e provincia/cantone della fonte.
Un record con provincia assente, non riconciliabile o ambiguamente localizzato
non viene attribuito a `CO`, `VA` o `VB` per deduzione dal nome della città, dal
CAP o dalla prossimità al confine. Il perimetro autorizza la ricerca in queste
aree, ma non autorizza a dichiarare che ogni farmacia dell'area sia presente o
aggiornata.

Per l'anagrafica completa del Ticino la pipeline usa la lista cantonale PDF
`Lista_Farmacie.pdf`, che comprende le sedi del cantone anche nel Locarnese. Il
PDF viene richiesto prima sul canale cantonale `www4.ti.ch` e poi sul mirror
tecnico `m4.ti.ch`; se il documento è temporaneamente irraggiungibile, le
quattro tabelle anagrafiche OFCT sono una fonte secondaria di recupero per le
sole regioni che pubblicano una tabella. Le righe OFCT aggiornano un record
precedente solo dentro un catalogo già completo: non sostituiscono il PDF e non
possono cancellare o inventare la copertura del Locarnese.

Quando il PDF è valido, le righe OFCT già scaricate per i turni completano solo
il telefono mancante, con la pagina regionale in `fieldSources.phone`. Servono
stesso CAP, stessa via, nome compatibile e civico non in conflitto, in modo
univoco da entrambe le parti. Con le stesse prove uno slug ticinese ritirato
diventa un alias della scheda attuale; con un CAP diverso nome, via e civico
devono coincidere tutti. Gli slug ritirati stanno in
`data/pharmacy-ticino-retired.json`, dove quelli senza una scheda certa portano
il motivo in `unresolved`.

Per i turni usa le
quattro pagine regionali OFCT più la fonte associativa regionale
`https://www.farmacielocarnese.ch/`, registrata in
`sources.ticino.regionalSources.locarnese` come `active`, `html-scrape` e `P1D`.
Il parser Locarnese emette un intervallo soltanto quando Farmacia e Località
risolvono un'unica identità nel catalogo cantonale; righe ambigue o senza
match restano escluse e bloccano la pubblicazione della regione. La fonte
Locarnese non fornisce un'anagrafica completa: non si copiano da lì indirizzi,
telefoni o altri campi di sede e non si deduce un turno dalla sola anagrafica.
Il perimetro resta limitato alle cinque regioni di turno del Ticino, non a una
copertura nazionale dei cantoni svizzeri.

Directory, orari, turni e stato aperta/chiusa sono prodotti distinti. Una
farmacia presente nell'anagrafica italiana è una sede censita come aperta al
pubblico dalla fonte ministeriale, non una farmacia dichiarata aperta ora.

## Registro e gerarchia delle fonti

Ogni fonte usata dalla pipeline deve essere riconducibile a una giurisdizione
(`CH-<canton>`, `CH-TI/<regione>`, `IT-CO`, `IT-VA`, `IT-VB`) e registrare almeno
URL, tipo, metodo di accesso, frequenza dichiarata, fuso orario, stato e note
di verifica. Le fonti regionali del Ticino vivono nel blocco
`regionalSources` dell'entry cantonale `ticino`; ciò estende il contratto delle
fonti senza aggiungere cantoni alla mappa nazionale.
Le entry possono vivere in `data/pharmacy-sources-registry.json` e seguono gli
stati `unverified`, `active`, `blocked` e `degraded`.

Il registro dichiarativo dell'anagrafica di confine è
`data/pharmacy-border-sources.json`. Dichiara perimetro, fonte ufficiale,
licenza e frequenza per il catalogo completo del Ticino
(`data/pharmacies-ticino-complete.json`) e per il catalogo italiano
(`data/pharmacies-italy-border.json`), oltre alla fonte OSM per l'arricchimento
facoltativo. `scripts/check-pharmacy-border-data.mjs` valida il registro e
`scripts/check-pharmacy-data-health.mjs` usa le frequenze dichiarate per
controllare la freschezza. `data/pharmacies-ticino.json` resta il sottoinsieme
storico per i consumer esistenti.

L'importatore e `scripts/lib/pharmacy-border-parser.mjs` applicano il perimetro
con le sigle `CO/VA/VB`, l'etichetta e i metadati del Ticino e gli URL delle
fonti definiti nel codice. Le voci `italy-border` e `ticino-complete` del
registro possono fornire al loader le stesse aree e gli URL canonici. La
scoperta del PDF, i mirror cantonali e i controlli di identità restano
responsabilità dei connettori. Il riquadro di interrogazione OSM è una costante
del parser e serve a cercare candidati per l'arricchimento delle sedi
ufficiali. Il registro nazionale `data/pharmacy-sources-registry.json`
descrive le fonti dei turni e le relative regioni ticinesi.

Una fonte entra in `active` solo dopo una verifica documentata. Una fonte
`unverified` non abilita la pubblicazione automatica dei campi che dovrebbe
fornire. `blocked` richiede un accesso effettivamente negato; `degraded`
richiede un problema di stabilità o qualità documentato. La sola presenza di
un URL, anche se raggiungibile, non rende una fonte `active` e non dimostra un
turno live.

`officialSourceUrl` è il link alla fonte di riferimento. Non è un
`sourceFetchedAt`, non è un `PharmacyDuty` e non può essere usato per dedurre
giorno, orario, farmacia di turno o stato `aperta ora`. Per una distinzione
operativa tra link di fonte e turno live, vedere la [mappa cantonale delle
fonti](data-sources/pharmacy-cantons.md#link-di-fonte-e-turno-live-non-sono-la-stessa-cosa).

La gerarchia è questa:

- una fonte ufficiale o un partner verificato può sostenere un dato di turno
  solo quando pubblica esplicitamente la finestra o lo stato pertinente;
- una fonte associativa o una farmacia può arricchire un record pubblico, ma
  non diventa per questo una prova implicita di "aperta ora", `24h` o turno
  verificato;
- una directory di terzi è fonte di discovery o confronto, non fonte unica per
  attestare un turno.

### Ticino (`CH-TI`)

- Fonte live per i turni delle quattro regioni e fonte secondaria di recupero
  anagrafico:
  [Ordine dei Farmacisti del Cantone Ticino — farmacie di turno](https://www.ofct.ch/farmacieturno/),
  con pagine regionali HTML server-rendered. La fonte primaria dell'anagrafica
  completa resta la lista cantonale PDF.
- Il sito OFCT dichiara `crawl-delay: 10`; il connettore deve rispettarlo e
  mantenere un User-Agent identificabile.
- Fonte associativa regionale attiva per gli intervalli del Locarnese:
  [farmacielocarnese.ch](https://www.farmacielocarnese.ch/), con
  `accessMethod: "html-scrape"`, `fetchFrequency: "P1D"`, fuso
  `Europe/Zurich` e `status: "active"`. Il parser dedicato legge la tabella
  server-rendered e richiede il matching univoco con il catalogo cantonale
  prima di emettere un turno.
- Il dominio Locarnese pubblica intervalli e località, non un'anagrafica
  completa: i dati di turno non vengono usati per inventare o sovrascrivere
  indirizzi, telefoni o altre proprietà della sede. Un match mancante o
  ambiguo è fail-closed e non rende la regione pubblicabile.

### Italia (`IT-CO`, `IT-VA`, `IT-VB`): fonte primaria open data

La fonte primaria italiana è il dataset [Open Data — Farmacie del Ministero della Salute italiano](https://www.dati.salute.gov.it/it/dataset/farmacie/). È un export
pubblico in CSV, JSON e XML, distribuito con Italian Open Data Licence v2.0 e
con frequenza di aggiornamento dichiarata giornaliera.

Il dizionario del dataset espone, tra gli altri:

- `cod_farmacia`, identificativo univoco della farmacia/sede;
- `descrizione_farmacia`, `indirizzo`, `cap`, `comune`, `frazione`;
- `cod_provincia`, `sigla_provincia` e `provincia`;
- `data_inizio_validita` e `data_fine_validita`;
- `latitudine` e `longitudine` quando presenti;
- la tipologia della sede: ordinaria, succursale, dispensario o dispensario
  stagionale.

Il dataset è una base anagrafica e territoriale. Non è una fonte di orari di
apertura, servizi disponibili o numero di telefono: questi campi non devono
essere dichiarati disponibili perché la fonte elenca la farmacia. La data di
validità ministeriale non equivale a uno stato "aperta ora" e non abilita da
sola turni, reperibilità, servizio notturno o indicazione `24h`.

L'import italiano filtra esclusivamente `sigla_provincia ∈ {CO, VA, VB}` e
conserva l'identificativo ministeriale. Un record fuori da questo insieme non
entra nel dataset pubblico del perimetro transfrontaliero.

### Fonti secondarie e arricchimento OSM

[OpenStreetMap](https://www.openstreetmap.org/) è l'unica fonte secondaria
riutilizzata automaticamente dalla pipeline: può fornire coordinate, orari,
telefono, sito e alcuni tag di servizio quando la corrispondenza con la sede
ufficiale è univoca. Ogni campo derivato conserva URL dell'elemento OSM,
timestamp e licenza ODbL.

[Farmacia Aperta](https://farmacia-aperta.eu/) è il servizio web/app presentato
da [Federfarma Lombardia](https://www.federfarmalombardia.it/servizi/app-mobile-farmacia-aperta/).
Può essere consultato manualmente come fonte di confronto, ma non viene
scaricato, copiato o sottoposto a scraping dalla pipeline: i suoi termini di
servizio vietano la copia automatica/manuale senza autorizzazione scritta e il
servizio è limitato alla Lombardia. Un eventuale export autorizzato richiederebbe
una decisione separata e una provenienza campo per campo.

L'arricchimento è facoltativo e campo per campo:

- l'arricchimento OSM non sostituisce l'identità, la provincia o l'indirizzo
  della fonte ufficiale;
- richiede una corrispondenza verificata con l'identificativo ministeriale o,
  in sua assenza, con nome, indirizzo, CAP e provincia senza ambiguità;
- richiede URL della pagina/risorsa, timestamp di recupero e provenienza del
  singolo campo;
- non presuppone copertura uniforme: un tag OSM assente non viene riempito con
  una deduzione dalla località o da una sede vicina;
- non trasforma una fonte associativa in prova sufficiente per un turno
  `verified` quando mancano una verifica esplicita e una finestra temporale
  corrente.

Se la risorsa pubblica non è accessibile, non espone il campo, è stale, oppure
la corrispondenza non è certa, il campo secondario non viene pubblicato. Non si
usano endpoint privati, credenziali o dati non visibili pubblicamente come
fallback documentale.

### Places nel piano di arricchimento

Le schede 1a e 1b del piano D1–D5 prevedono Places come fonte per i fatti
mancanti dopo le fonti gratuite. Per le farmacie i candidati includono
telefono, sito, orari e dotazioni verificate. La fonte ufficiale conserva
la precedenza, il match richiede identità e sede univoche e i fatti portano
la propria fonte e data di verifica. Le fonti abilitate per i turni restano
quelle del registro. Le regole e la configurazione oggi in uso, che
conservano il solo Place ID, sono descritte nella
[guida all'arricchimento](pharmacy-enrichment.md).

Lo snapshot ammette soltanto i campi del suo contratto esplicito, corredati
da provenienza verificata. Recensioni, foto, valutazioni e relativi conteggi
sono esclusi dallo snapshot. Il JSON-LD esclude recensioni e
aggregateRating.

## Campi disponibili e limiti dichiarati

| Campo | Fonte ministeriale italiana | OpenStreetMap | Regola pubblica |
| --- | --- | --- | --- |
| Identità e localizzazione | Sì, nei campi anagrafici e territoriali | Solo confronto/corrispondenza | Prevale la fonte primaria; record ambiguo escluso |
| Validità della sede | Sì, con date di validità | Non applicabile | Serve a valutare la presenza anagrafica, non l'apertura attuale |
| Orari | **No** | Solo se il tag è presente e tracciato | Omettere se assenti, vecchi o non riconciliati |
| Servizi | **No** | Solo tag espliciti e tracciati | Non dedurre servizi dal tipo di farmacia o dalla città |
| Telefono | **No** | Solo se il tag è presente e tracciato | Non inventare né ricavare numeri da fonti non tracciate |
| Turno / aperta ora | **No** | **No** | Mai inferire dalla presenza nel dataset o dalla mappa |

Le colonne "No" descrivono il limite operativo della fonte ministeriale, non
un'affermazione che il campo non possa mai esistere in nessuna fonte. Un campo
secondario può comparire soltanto con la sua propria fonte, timestamp e stato
di verifica.

## Timestamp e provenienza

Ogni record o dataset pubblicato deve conservare una provenienza leggibile e
riutilizzabile:

- `sourceUrl` identifica la pagina o il file da cui proviene il dato;
- `officialSourceUrl` identifica il punto di ingresso registrato nel registry;
- `sourceType` distingue almeno fonte ufficiale e fonte associativa;
- `fetchedAt` (o `_fetchedAt` a livello dataset) è l'istante dell'ultimo
  recupero riuscito, in ISO 8601 UTC;
- `sourceUpdatedAt`, se fornito dalla fonte, è la data/ora dichiarata dalla
  fonte e resta distinta dal momento in cui noi abbiamo scaricato il file;
- `lastVerifiedAt` indica una verifica umana o di validazione, non va
  automaticamente riscritto a ogni fetch;
- `sourceFetchedAt` indica l'ultimo recupero riuscito da un connector per la
  fonte del registry; resta assente finché quel connector non esiste o non ha
  prodotto un fetch verificato;
- `generatedAt` indica la generazione del dataset o della pagina, non
  l'aggiornamento della farmacia alla fonte.

Per un campo proveniente da OSM la provenienza deve
essere conservata a livello di campo oppure in una struttura equivalente che
non permetta di confonderla con i campi ministeriali. Se non è possibile
conservare questa distinzione, l'arricchimento non viene pubblicato.

L'interfaccia mostra fonte e ultimo recupero per i dati dinamici. Se la fonte
non comunica una propria data di aggiornamento, l'etichetta deve dire
"recuperato il" e non "aggiornato il". Un timestamp mancante non viene
sostituito con la data di build, con la data odierna o con una stima.

## SLA e freschezza

- Il dataset ministeriale dichiara un aggiornamento giornaliero; questo è un
  attributo della fonte, non una garanzia di stato in tempo reale. La pipeline
  deve registrare ogni fetch riuscito e non rinnovare il timestamp in caso di
  errore.
- I turni Ticino restano soggetti al fetch giornaliero delle fonti regionali
  registrate (OFCT e Locarnese). Un
  fetch fallito conserva l'ultimo record valido solo fino alla scadenza già
  dichiarata; non prolunga `endsAt` e non mantiene un turno come attivo oltre
  tale istante.
- Le frequenze `P1D` e `P30D` nel registry cantonale descrivono il ritmo da
  valutare per il futuro aggiornamento della fonte; per le entry `unverified`
  non sono una prova che un fetch sia già avvenuto. Senza `sourceFetchedAt`, la
  mappa offre solo orientamento alla fonte e nessun dato di turno.
- OSM non introduce uno SLA sanitario o di apertura. Ogni campo
  arricchito deve avere una propria verifica di freschezza; se la freschezza o
  il timestamp non sono dimostrabili, il campo viene omesso.

La dashboard di salute deve distinguere almeno: copertura delle cinque regioni
di turno del Ticino, numero di record per regione, età dell'ultimo fetch,
errori di recupero, record fuori perimetro, collisioni di identità e campi
secondari privi di provenienza. Un'area senza record verificati è una copertura
non disponibile, non uno zero da riempire con dati stimati.

## Validazione e comportamento dei campi non verificati

I campi necessari a identificare e localizzare una sede sono bloccanti:

- per `IT-*`: identificativo ministeriale, nome, indirizzo, CAP, comune,
  `sigla_provincia` ammessa e paese `IT`;
- per `CH-TI`: identificativo, nome, indirizzo, CAP, località, cantone `Ticino`
  e paese `CH`, secondo i campi pubblicati dalla fonte cantonale.

Se uno di questi campi è mancante, invalido o ambiguo, il record non viene
pubblicato come scheda verificata. Lo slug o le coordinate non possono
sostituire un'identità mancante; non si completa la localizzazione con una
geocodifica silenziosa.

Per i campi opzionali vale questa regola:

- campo assente nella fonte: omettere il campo o mostrare "non disponibile";
- campo presente ma senza provenienza, timestamp o corrispondenza certa:
  trattarlo come `unverified` e ometterlo dalla pubblicazione fattuale;
- conflitto tra fonti: mantenere il valore in revisione (`pending_review` o
  `conflicting`) e non scegliere arbitrariamente una versione;
- dato non più fresco della soglia prevista: non presentarlo come corrente;
  conservarlo solo se chiaramente marcato storico/stale, altrimenti ometterlo.

In particolare, un campo `openingHours`, `services` o `phone` mancante dal
dataset del Ministero resta mancante. Non si inserisce un valore vuoto come se
fosse verificato, non si copia un valore da una farmacia vicina e non si deduce
"aperta", "di turno" o `24h` dall'esistenza della sede. Un valore proveniente
da OSM può essere mostrato solo con la propria
provenienza e il proprio timestamp.

## Disclaimer e pubblicazione

Ogni pagina che mostra una farmacia o un dato di turno riporta fonte e
timestamp del recupero. Le pagine distinguono esplicitamente:

- "sede presente nell'anagrafica";
- "orario/servizio/telefono pubblicato da una fonte secondaria";
- "turno o stato corrente", solo quando esiste una fonte che lo espone e la
  verifica è valida.

La hub nazionale `/farmacie/` può mostrare un link del registry e il suo stato
per ciascun cantone. Quel link è navigazionale: la hub non lo presenta come un
calendario live e non pubblica nomi, date o fasce orarie dedotte dalla pagina
collegata. Un turno compare solo dopo il normale percorso connector, validatori
e controllo di freschezza.

Il sito non promette elenco nazionale italiano, completezza delle province
oltre `CO`/`VA`/`VB`, orari, servizi, telefono, reperibilità o apertura in
tempo reale quando questi dati non sono presenti e verificati. Non dichiara
"aperta ora", "24h" o un turno comunale per inferenza.

Per un bisogno urgente l'utente deve verificare direttamente con la farmacia o
con il servizio locale competente. Il disclaimer non deve implicare che il
numero di telefono sia disponibile: per alcune sedi la fonte primaria non lo
pubblica.

Non è prevista la pubblicazione automatica di articoli, pagine evergreen,
alert o consigli sanitari a partire dalla sola anagrafica. La verticale
pubblica directory e turni solo nei limiti dei dati effettivamente verificati.
