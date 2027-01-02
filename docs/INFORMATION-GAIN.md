# Information Gain — come si misura, e cosa dice oggi

Riferimento per `npm run audit:information-gain` e per il blocco di confronto
`build-plugins/shared/nearestMunicipalityComparison.ts`. Issue: #5002.

Questo documento **non** è una strategia di contenuto. È la definizione
operativa di una metrica, il numero che quella metrica dà oggi su ogni famiglia
di pagine, e la procedura per rifare la misura.

## La domanda

Il brevetto Google US8140449B1 chiede, di una pagina: dato tutto quello che
l'utente **ha già visto**, quanto aggiunge questa? La riformulazione usata qui
— la sola calcolabile dall'HTML emesso, senza LLM e senza modelli di embedding
— è:

> tra le pagine costruite dallo **stesso template**, quale quota della prosa di
> questa pagina non è già sulle sorelle?

Se la risposta è «nessuna», togliere quella pagina dall'indice non rende il
corpus meno completo: è la definizione di gain zero.

## Perché serviva una misura nuova

`audit-content-duplicates.mjs` fa l'hash SHA-256 del corpo e segnala le
collisioni **esatte**. Una famiglia mail-merge non collide mai: cambi il nome
del comune e una cifra e l'hash è diverso. Misurato il 2026-08-24 in
produzione, le pagine `/tasse-frontalieri-comune/` erano tutte verdi su
content-duplicates **mentre cinque su sette portavano cifre identiche**
(`0,55 %`, `−647 €`) e prosa identica parola per parola. La quasi-duplicazione
non era coperta da nessun gate.

## Le due maschere

Confrontare il testo grezzo non funziona. Due pagine fiscali dicono:

```
A Tradate  l'addizionale comunale IRPEF è 0,7%.
A Bregnano l'addizionale comunale IRPEF è 0,55%.
```

Carattere per carattere sono diverse, quindi qualunque hash le chiama distinte
e la metrica premia il mail-merge — l'opposto di ciò che serve. Prima del
confronto ogni segmento passa da due maschere:

1. **Numeri → `#`.** Una cifra slottata è dato, non prosa. Il dato conta, ma
   conta una volta sola (campo `distinctDataValues`), non rendendo nuova la
   frase che lo contiene.
2. **Token identitari della pagina → `@`.** Presi da `<title>`, `<h1>` e slug
   URL, meno una stop-list. «Tradate» sulla pagina di Tradate e «Bregnano» su
   quella di Bregnano diventano entrambi `@`, e le due frasi collassano.

La maschera è **asimmetrica per costruzione**: ogni pagina è mascherata con i
*propri* token, mai con l'unione della coorte. Mascherare anche i vicini
cancellerebbe l'unica cosa che differenzia le pagine — una tabella che nomina i
comuni vicini è differenziazione vera e deve sopravvivere alla misura.

## Le coorti

La coorte non è una tabella di regex per famiglia, è derivata dalla pagina:
**locale + `<h1>` mascherato**. L'`h1` è emesso da un solo `copy.h1()` per
famiglia, quindi è identico su tutta la famiglia per costruzione e non cambia
se una pagina ha una sezione opzionale in più.

La prima versione usava lo scheletro completo degli heading e **frammentava**:
una sezione opzionale (la webcam che un comune ha e il vicino no) spezzava una
famiglia in tre coorti da quattro, tutte sotto `minCohortPages`, cioè un gate
che non misurava niente proprio dove la famiglia è più grande.

Una coorte da una pagina non viene valutata: senza sorelle non c'è ridondanza.

## Il gate

`scripts/audit-information-gain.mjs`, registrato in `scripts/audit-all.mjs`,
quindi gira in `post-deploy-validate-dist.yml` sul corpus **riassemblato**. Due
modi di fallire, entrambi **tassi** e non conteggi (AGENTS.md #1, eccezione
dist — un ratchet assoluto sfarfalla sotto `AUDIT_SAMPLE_RATE`):

1. una coorte **non** nell'inventario scende sotto `MEDIAN_IGS_FLOOR_PCT` (5 %);
2. una coorte **nell'inventario** peggiora oltre `REGRESSION_TOLERANCE_PCT`
   (1,5 punti) rispetto al valore registrato.

`KNOWN_LOW_GAIN_COHORTS` è lo stesso dispositivo di
`tests/gate-wiring-baseline.json`: l'inventario di un difetto preesistente,
reso visibile perché smetta di crescere, che può solo **scendere**. Una coorte
che risale sopra il floor non fa fallire la run — stampa una riga «togli questa
riga dall'inventario». Su un dist riassemblato (pagine emesse mesi fa da codice
che non esiste più) un'uguaglianza su un tasso sfarfallerebbe per il solo churn
del corpus, e un gate che sfarfalla viene spento entro una settimana.

La tabella completa per coorte è **stampata a ogni run**, così la soglia
successiva si stringe su un dato.

### Perché il floor è 5 % e non il 40 % della issue

La issue chiedeva IGS > 40 % sulle pagine chiave. Il 40 % resta un obiettivo
informativo per le coorti che non lo hanno ancora raggiunto, non una soglia da
abbassare per assorbire un risultato debole. Quando una fix lo raggiunge, il
valore resta **riportato** per coorte
(`cohortsBelowIssueTarget40`), il gate morde a 5 %: «la pagina mediana ha almeno
una frase su venti che le sorelle non hanno».

## La baseline misurata (2026-08-24, produzione)

Campione: 12 URL per famiglia dalle sitemap di produzione, equispaziati (40 per
le tre famiglie chiave), scaricati e passati all'auditor.

| coorte | median IGS | pagine | pagine a gain zero |
|---|---|---|---|
| `it:/aziende/` (profili datore) | **50,0-52,2 %** | 13 + 15 | 0 |
| `it:/lavoro-ticino-` (professioni) | 21,4 % | 3 | 0 |
| `it:/vivere-in-ticino/comuni-di-frontiera/` | 11,5-15,4 % | 12 + 32 | 0 |
| `it:/vivere-in-germania-lavorare-in-svizzera/` | 5,1 % | 6 | 0 |
| `it:/vivere-in-austria-lavorare-in-svizzera/` | 1,8 % | 8 | 0 |
| `it:/tasse-frontalieri-comune/` | **0,0 %** | 30 | **29** |
| `it:/vivere-in-liechtenstein-lavorare-in-svizzera/` | **0,0 %** | 8 | **8** |
| `it:/vivere-in-francia-lavorare-in-svizzera/` | **0,0 %** | 3 | 3 |
| `it:/stipendio-medio-svizzera-` | 0,0 % | — | — |

**La famiglia dei profili datore è il controllo.** Stesso shell, stessa nav,
stesso footer delle altre, ma un payload per pagina reale (le posizioni aperte
di quel datore): 50 %, otto volte le famiglie comunali. È questo che dice che
la metrica misura il payload e non la cromatura.

Le famiglie comunali erano mail-merge: `irpefAddizionale` prende **nove** valori
distinti su 518 comuni (346 righe condividono 0,55 %), quindi nemmeno i numeri
differenziavano le pagine.

## I 37 offender del 2026-09-01, scomposti (issue #6975)

La run `33460354951` ha misurato **37 coorti sotto floor su 159 gated**
(9817 pagine in coorte, `sampleRate` 0,25, nessuna baseline: soglia assoluta).
Trentasette sembrava un cluster nuovo rispetto alle 3 righe dell'inventario, e
oggi sono tutte e 37 inventariate con la mediana misurata (inventario a 40 voci,
vedi «E allora come si inventaria una coorte che porta il `~`» più sotto).
Non lo è: sono **cinque famiglie**, ognuna spezzata in più coorti perché ogni
variante di `h1` è una coorte a sé. 22 + 4 + 4 + 4 + 3 = 37: le famiglie
coprono tutti gli offender, nessuno resta fuori.

| Famiglia | Coorti | Mediana | Cos'è la pagina |
|---|---|---|---|
| Calcolatori di stipendio netto (`/calcola-stipendio/`, `/gehalt-berechnen/`, `/calculate-salary/`, `/calculer-salaire/`) — **risolta, vedi sotto** | 22 | 0–4 % → **6,5–19,4 %** | una combinazione RAL × figli × stato civile × regime frontaliero |
| Tempi di attesa alla dogana (`/tempi-attesa-dogana/` e traduzioni) | 4 | 0 % | un valico, 13–18 segmenti in tutto |
| Premi cassa malati (`/premi-cassa-malati/` e traduzioni) — **risolta, vedi sotto** | 4 | 2,6–2,7 % → **5,6 %** | un cantone × una fascia d'età |
| Aziende che assumono, settimanali (`/aziende-che-assumono/` e traduzioni) — **risolta, vedi sotto** | 4 | 2,8–4,9 % | una città × una settimana |
| Landing professione × cantone flat-slug (`it:/lavoro-`, e le sue traduzioni) | 3 | 2,9–4,3 % | una professione in un cantone |

Tutte e cinque hanno la stessa forma: **il payload per pagina è numerico**
(stipendio netto calcolato, minuti di coda, premio mensile, conteggio di
posizioni aperte), e i numeri sono mascherati a `#` per costruzione — è la
maschera n. 1, quella senza la quale la metrica premierebbe il mail-merge.
Non sono quindi «nuove istanze di #6328», che è un problema di **prosa** a
template fisso attorno a una riga BFS: sono famiglie in cui la prosa è
davvero una sola e il dato è tutto. Alzarle significa dare a ogni pagina una
frase che le sorelle non hanno, non riscrivere quella che c'è.

Perché non sono già inventariate: fino a questa correzione **l'etichetta di
coorte non era una chiave affidabile**. `KNOWN_LOW_GAIN_COHORTS` è indicizzato
per etichetta, ma l'etichetta si ricava dal prefisso comune dei path
**campionati** e il passo sui caratteri scattava solo quando nessun segmento
intero era comune. Risultato: la stessa famiglia flat-slug si chiamava
`it:/lavoro-` in italiano e `en:/en/~896cea` in inglese — leggibile da una
parte, un hash di disambiguazione dall'altra, perché `/en/` collideva con ogni
altra famiglia flat inglese. Inventariare `de:/de/` avrebbe significato
registrare un valore per famiglie diverse insieme. Ora il prefisso di caratteri
si applica anche **dopo** i segmenti comuni (`/en/jobs-`, `/de/arbeit-`), e il
report stampa lo `skeletonHash` di ogni coorte gated, che è l'identità del
template e non dipende da quali pagine il run ha campionato.

Restava però un residuo, chiuso da #7384: l'etichetta continua a dipendere dal
**bucket** campionato, e `audit-all.mjs` lo ruota a ogni run
(`AUDIT_SAMPLE_SALT=$GITHUB_RUN_NUMBER`, così in `round(1/rate)` run si copre
tutto il dist). Un bucket che pesca solo i calcolatori `…-100000-chf-…` chiama
la famiglia `it:/calcola-stipendio/stipendio-netto-100000-chf-`, il bucket dopo
la chiama `it:/calcola-stipendio/stipendio-netto-`: con un inventario cercato
per uguaglianza, una forma risolveva e l'altra finiva `below-floor`, e il gate
lampeggiava col numero di run a contenuto immutato. La risoluzione ora è per
**relazione di prefisso** (`resolveInventoryEntry` in
`scripts/lib/informationGain.mjs`, condivisa dal gate su dist e dal live-scan):
un'etichetta che **estende** una chiave inventariata risolve a quella chiave.

Due conseguenze operative:

- **le chiavi di `KNOWN_LOW_GAIN_COHORTS` sono tronchi di famiglia**, non
  l'etichetta che un run stretto ha stampato. Il verso opposto non è accettato
  di proposito — un campione può solo allungare il prefisso comune, mai
  accorciarlo, quindi un'etichetta che **tronca** una chiave è una famiglia più
  larga e prenderebbe una baseline che non è la sua;
- **il report dice quale riga ha risposto** (`inventoryKey`, accanto a
  `label` e `skeletonHash`, sia nella tabella delle coorti che in
  `recoveredCohorts` / `ratchets`): è la riga da togliere quando una famiglia
  risale sopra il floor, e non coincide più necessariamente con l'etichetta.

Un tronco di famiglia però resta un'ipotesi finché non lo si misura sugli slug
che il build **emette davvero**: le prime due chiavi inventariate erano state
calibrate solo su coppie sintetiche di slug (issue #7383). Oggi i path emessi
delle tre famiglie sono committati in
`tests/fixtures/information-gain-emitted-slugs.json` (comando di estrazione e
data dentro il file) e `tests/information-gain-metric.test.ts` ri-deriva ogni
chiave con `commonPathPrefix()` sull'insieme pieno, su ogni coppia e su ogni
leave-one-out — i sottoinsiemi perché un run campionato vede solo una parte
della famiglia, e una chiave che regge sull'intero ma non su un sottoinsieme
risolve a run alterni. **Aggiungere una riga all'inventario senza aggiungere i
suoi slug emessi alla fixture fa fallire quel test**, di proposito.

Il suffisso `~<skeletonHash>` resta fuori dalla relazione: viene aggiunto solo
quando **due template distinti** si riducono alla stessa etichetta, e farli
risolvere entrambi alla chiave nuda condividerebbe la baseline che quel
suffisso esiste per tenere separata.

### E allora come si inventaria una coorte che porta il `~` (issue #7382)

Le due conseguenze qui sopra, messe insieme, lasciavano queste 37 coorti in un
buco: il tronco di famiglia non le risolve (la relazione di prefisso è rifiutata
di proposito su un'etichetta col `~`), e l'uguaglianza pretende una stringa la
cui prima metà — il prefisso comune dei path **campionati** — cambia col bucket.
Misurato sulla stessa famiglia immutata: la run `33460354951` chiamava una
coorte di calcolatori `it:/calcola-stipendio/~2b6ed2`, il campione live del
2026-09-05 la chiama `it:/calcola-stipendio/stipendio-netto-~2b6ed2`. Nessuna
delle due forme di chiave copre entrambe. Non erano fuori dall'inventario per
scelta: erano **non-inventariabili**.

Esiste però un'identità che non si muove, e il report la stampa già per questo
motivo: lo **`skeletonHash`**, cioè l'hash dell'`h1` mascherato — il template.
Verificato identico nelle due misure su tutte e 22 le coorti dei calcolatori e
su quelle di premi, aziende-settimanali e landing professione, **a cavallo del
cambio di etichetta di #7332**. Da #7382 `KNOWN_LOW_GAIN_COHORTS` accetta quindi
una terza forma di chiave:

| Forma | Esempio | Risolve |
|---|---|---|
| tronco di famiglia | `it:/stipendio-medio-svizzera-` | ogni etichetta che lo **estende**, senza `~` |
| etichetta esatta | `it:/lavoro-ticino-` | solo se stampata identica |
| **identità di template** | `it:~2b6ed2` | ogni etichetta di **quel** template in **quel** locale, qualunque prefisso abbia prodotto il bucket |

È più stretta della relazione di prefisso, non più larga: lo hash è
**per-template** dove il tronco copre una famiglia intera, quindi non può dare a
una coorte la baseline di un'altra — che è il caso che il `~` esiste per
impedire. L'ordine di risoluzione segue la specificità: etichetta esatta,
identità di template, tronco di famiglia.

Le 37 righe sono entrate con la mediana **misurata** dalla run `33460354951`
(`topOffenders[].metric` dell'artifact `audit-reports-33460354951-1`), non con
un valore stimato: l'inventario è passato da 3 a 40 voci e le cinque famiglie
non producono più offender `below-floor`. Il floor resta 5 % e la tolleranza
1,5 punti, quindi una discesa di una di queste coorti resta rossa — e ognuna
esce dall'inventario quando `recoveredCohorts` dice che è risalita.

Due dettagli che si vedono solo guardando i dati:

- i tempi di attesa alla dogana erano stati misurati sotto
  `/guida-frontaliere/tempi-attesa-dogana/`, mentre le sitemap oggi servono
  `/traffico-dogane/`. La chiave sopravvive al rename **di proposito**: è
  l'identità del template, non il path;
- `de:/de/unternehmen-einstellen/` e `en:/en/companies-hiring/` non collidevano
  ancora nella run del 2026-09-01, quindi il report non ne stampava il suffisso.
  Il loro `skeletonHash` (`3b9ffd`, `a17e23`) viene dalla misura del 2026-09-05;
  la mediana registrata resta quella del 2026-09-01, che è la popolazione che il
  gate giudica.

L'asimmetria del ratchet cambia di conseguenza, ed è l'unica cosa che il resto
del meccanismo doveva sapere. La condizione «togli la riga solo se l'etichetta
è UGUALE alla chiave» esiste per non smontare la riga di una **famiglia** sulla
base di una sotto-famiglia campionata; una chiave di identità-template non è una
famiglia, è una coorte, quindi qualunque run che la misura la misura per intero.
Scritta com'era (`key === label`) nessuna delle 37 righe sarebbe mai potuta
uscire dall'inventario — un inventario che può solo crescere è esattamente ciò
che un inventario non deve essere. La regola sta ora in un posto solo
(`isFamilyWideMeasure`), condivisa dal gate su dist e dal live-scan.

La prova per riga sta in `tests/fixtures/information-gain-emitted-slugs.json`,
sezione `templates`: per ogni chiave le etichette **osservate** nelle due run, e
`tests/information-gain-metric.test.ts` verifica che tutte risolvano a quella
riga e che **nessuna** risolva senza lo hash — cioè che la chiave di
identità-template non sia decorativa.

## Cosa è cambiato con #5002

Le sei famiglie comunali hanno preso
`build-plugins/shared/nearestMunicipalityComparison.ts`: i sei comuni
geograficamente più vicini, le cifre che tra loro differiscono davvero, e la
prosa che dice dove sta **questo** comune in quel gruppo. È page-specific per
costruzione — l'insieme dei vicini di un comune è unico di quel comune — non
per scrittura.

Quattro famiglie su sei avevano al suo posto
`X_ABOVE_FLOOR.filter(self).slice(0, 6)`: gli **stessi sei link su ogni
pagina**, cioè lo stesso difetto che la PR #5107 ha rimosso dagli articoli
(3.070 su 3.086 senza un link in entrata perché ogni pagina linkava le stesse
cinque). Quel costrutto è ora vietato da un test sui sorgenti
(`tests/nearest-municipality-comparison.test.ts`).

Effetto misurato rendendo **tutte** le pagine above-floor di ognuna delle sei
famiglie e ripassandole all'auditor (le quattro famiglie estere vanno misurate
così: le loro pagine live sono ancora quelle di prima della fix):

| coorte | pagine | prima | dopo | pagine a gain zero |
|---|---|---|---|---|
| `it:/vivere-in-ticino/comuni-di-frontiera/` | 27 | 11,5-15,4 % | **15,6 %** | 0 → 0 |
| `it:/vivere-in-germania-lavorare-in-svizzera/` | 22 | 5,1 % | **11,1 %** | 0 → 0 |
| `it:/tasse-frontalieri-comune/` | 27 | 0,0 % | **9,1 %** | 29 → **0** |
| `it:/vivere-in-liechtenstein-lavorare-in-svizzera/` | 8 | 0,0 % | **6,1 %** | 8 → **0** |
| `it:/vivere-in-francia-lavorare-in-svizzera/` | 8 | 0,0 % | **5,6 %** | 3 → **0** |
| `it:/vivere-in-austria-lavorare-in-svizzera/` | 8 | 1,8 % | **4,2 %** | 0 → 0 |

Il numero che conta più della percentuale è la colonna a destra: **nessuna
pagina resta senza niente di proprio**.

Cinque famiglie su sei passano il floor. L'Austria no, e sta
nell'inventario col suo valore post-fix: quel corridoio non ha alcun regime
frontalieri (art. 15 §4 DBA-A abrogato nel 2006), quindi la pagina è dominata da
un unico spiegatore legale che è **identicamente vero** per ogni comune — ~29 dei
~32 segmenti contati. Non c'è una realtà per-comune nascosta dal template: il
dataset dà popolazione, distanza su strada e valico più vicino, e il blocco del
confronto le espone già tutte e tre. Alzare quella coorte vuol dire trovare un
fatto per-comune che oggi non abbiamo, non riscrivere quello che c'è.

## #11432 — Fiscale: il profilo relazionale del comune

La coorte italiana `it:/tasse-frontalieri-comune/~79b3fa` partiva da circa
**9,0 %**: la tabella mostrava aliquota, distanza, affitto e popolazione, ma la
maschera dei numeri trasformava quei valori in `#` e il testo normativo era
condiviso. La causa era quindi la stessa classe di mail-merge rilevata da
#5002, non un problema del dataset o del calcolo fiscale.

La pagina mantiene il confronto geografico locale e ora aggiunge fatti
relazionali calcolati sui dati già pubblicati: posizione tra tutti i comuni
above-floor per popolazione, distanza dal confine e affitto indicativo,
posizione sull'addizionale solo per i comuni che la applicano, e i comuni della
stessa provincia con popolazione più vicina. I pari merito non vengono ordinati
come se fossero diversi: `rankPeerRows` usa il confronto stretto e lo slug solo
come tie-break deterministico. Il regime senza addizionale della Valle d'Aosta
resta escluso dalla classifica fiscale, come già richiede
`services/irpefAddizionaleRegime.ts`.

La misura pre-merge sul renderer italiano, con tutte le 69 pagine above-floor,
porta la coorte target a **42,37 % su 47 pagine**, con **0 pagine a gain zero**.
Le altre due coorti strutturali misurano 41,23 % su 16 pagine e 46,37 % su 4
pagine. L'osservatore in `tests/information-gain-families-floor.test.ts` pinna
il target della issue a 40 % senza modificare il floor generale del gate. Il
comando live ufficiale resta
`node scripts/ci/information-gain-live-scan.mjs --per-family=12` e va
ricontrollato dopo il deploy.

## #6444 — Francia: il confronto numerico diventa prosa nominata

La ricorrenza di `it:/vivere-in-francia-lavorare-in-svizzera/` partiva da una
mediana del **5,6 %**: la tabella mostrava dati utili, ma la maschera dell'audit
trasforma le cifre in `#` e lascia soprattutto il guscio condiviso. La prima
fix manteneva la tabella geografica e aggiungeva, usando
`shared/peerCohortComparison.ts`, posizione tra i sei vicini sul canone
indicativo e sulla popolazione; la coorte si era fermata al **22,1 %**.

La fix completa mantiene quel blocco e aggiunge relazioni calcolate sui dati
già pubblicati: ranking sull'intero corridoio per popolazione, distanza
stradale e canone; gli stessi tre ranking nel dipartimento; comuni serviti dallo
stesso valico; e l'insieme dei valichi raggiunti dai sei vicini. I comuni sono
nominati nelle frasi, mentre le cifre restano dati e continuano a essere
mascherate dalla metrica. Il collegamento dipartimento–cantone–valico viene
esplicitato come fatto geografico, senza trasformarlo in una determinazione
del regime fiscale, che resta legata al cantone di lavoro.

Il replay pre-merge del 2026-10-07, su tutte le 20 pagine above-floor emesse dal
plugin, porta la coorte italiana più grande a **40,6 %** (da 22,1 %) e lascia
**0 pagine a gain zero**. Le coorti strutturali più piccole restano osservabili
separatamente e non vengono unite artificialmente. Il test osservatore è
`tests/information-gain-families-floor.test.ts`; il comando live resta quello
ufficiale `node scripts/ci/information-gain-live-scan.mjs --per-family=12` e va
ricontrollato dopo il deploy. Il floor generale del gate non cambia.

## #11039 — Germania: il profilo relazionale del comune

La coorte italiana `it:/vivere-in-germania-lavorare-in-svizzera/~bfc05f` partiva
da **8,9 %** su 22 pagine. Il leaf ripeteva invece gli stessi blocchi su
tassazione, giorni di non rientro, assicurazione e FAQ: numeri e nome del
comune non bastavano dopo le due maschere. La fix mantiene il confronto
geografico di `nearestMunicipalityComparison`, ma aggiunge prosa calcolata dal
dataset: rango per popolazione e distanza stradale con valore e vicini nominati,
gli altri comuni dello stesso Landkreis, gli altri comuni serviti dallo stesso
valico e l'insieme dei valichi coperti dai sei vicini più prossimi. Le posizioni
considerano solo valori strettamente davanti, quindi i pari merito non ricevono
un ordine inventato; i sort restano deterministici sullo slug.

Il contesto normativo comune è stato spostato sull'hub (con la nota sulla fonte)
e il leaf mantiene il fatto operativo sul telelavoro, il payload comunale, la
CTA e il confronto locale. La misura pre-merge del 2026-10-03, sul renderer
italiano e su tutte le 22 pagine above-floor della coorte, porta la mediana a
**40,0 %** e lascia **0 pagine a gain zero**. Le altre coorti emesse dallo
stesso renderer restano a 40,0 %, 41,2 % e 42,3 % nel medesimo replay.

L'osservatore è `tests/information-gain-families-floor.test.ts`, con soglia
40 %, e la copertura del renderer è in
`tests/german-border-municipality-pages.test.ts`. Il comando live ufficiale
resta `node scripts/ci/information-gain-live-scan.mjs --per-family=12` e va
ricontrollato dopo il deploy.

## #11873 — Italia: il profilo relazionale del comune di frontiera

La coorte italiana `it:/vivere-in-ticino/comuni-di-frontiera/` è stata la
peggiore fra quelle sane nella misura live del 2026-10-06: **18,8 % su 11
pagine**, contro l'obiettivo informativo del 40 %. Il renderer aveva già i sei
vicini geografici, ma la prosa nominava soltanto il raggio e l'estremo
dell'addizionale; affitto, distanza e popolazione restavano soprattutto celle
numeriche, che la maschera trasforma in `#`.

La fix mantiene quel vicinato e aggiunge classifiche nominate sui sette comuni
confrontati (pagina corrente più sei vicini) per addizionale, affitto indicativo,
popolazione e distanza dal confine. Aggiunge anche la posizione nella coorte
completa del corridoio e i due comuni della stessa provincia con popolazione più
simile. Sono relazioni calcolate dai campi già pubblicati: l'affitto resta
esplicitamente indicativo perché il dataset è una stima per fascia, non una
misura di mercato per comune.

Il replay pre-merge del 2026-10-06, su tutte le 27 pagine della coorte maggiore,
porta la mediana a **40,35 %** e lascia **0 pagine a gain zero**. Le altre
coorti strutturali del renderer misurano 41,36 %, 48,33 % e 41,36 %. Il test
osservatore è `tests/information-gain-families-floor.test.ts`, con soglia 40 %;
la verifica live resta `node scripts/ci/information-gain-live-scan.mjs
--per-family=12` dopo il deploy.

## #11678 — Professione × città: le offerte vere, non i conteggi

La coorte `it:/lavoro-` del live scan non è `/lavoro-ticino-` (le landing per
cantone) ma la famiglia professione × città di `professionCityLandings.ts`
(`sitemap-profession-cities.xml`, 91 pagine italiane il 2026-10-05). Live scan
del 2026-10-05: **14,5 %** su 11 pagine campionate, 8 segmenti propri su 61 per
pagina. Il resto della pagina era il contesto frontaliere di
`renderCantonSeoProse` (slot `city-landing`, lo stesso dell'hub città che la
pagina linka come CTA): circa 45 segmenti identici su tutte le pagine. Il
payload proprio era numerico (offerte, recenti, benchmark) e i datori stavano
solo in pillole sotto i 25 caratteri.

`build-plugins/professionCityInsights.ts` aggiunge, dal corpus di annunci del
build: i titoli reali delle offerte della coppia con il datore (al massimo 12),
la stessa professione nelle altre città della famiglia e le altre professioni
della città, in ordine di offerte attive e solo sopra il floor. In più la lista
dei datori ha una frase di testa, come le landing per cantone. Le frasi sono
testo semplice in un solo elemento, perché un `<a>` in mezzo alla frase la
spezzerebbe sotto la soglia di segmento; i link stanno in un elenco a parte.

Misura pre-merge: replay del renderer sul `data/jobs.json` reale disponibile in
locale (snapshot del 2026-07-22, 22.516 annunci), tutte le coppie sopra il floor:

| coorte più grande | pagine | prima | dopo | pagine a gain zero |
|---|---|---|---|---|
| `it:/lavoro-` | 68 | 14,5 % | **27,6 %** | 0 → 0 |
| `en:/en/jobs-` | 65 | 3,3 % | **22,8 %** | 9 → **0** |
| `de:/de/arbeit-` | 74 | 1,6 % | **20,3 %** | 17 → **0** |
| `fr:/fr/travail-` | 63 | 14,3 % | **26,3 %** | 0 → 0 |

Il «prima» italiano coincide con il live scan, quindi il replay è fedele. Il
40 % non è raggiunto e la soglia non si sposta. Il limite è il contesto
condiviso: nello stesso replay, togliendo dalla pagina anche il blocco
`renderCantonSeoProse` la coorte italiana sale al 54,2 % (en 59,1 %, de 59,1 %,
fr 52,2 %). Togliere quel contesto, insieme alle sue FAQ JSON-LD, è una scelta
editoriale e SEO che resta aperta. Non è stato fatto qui.

Il seguito della stessa issue completa quella leva: il contesto `city-landing`
non viene più copiato sulla leaf professione × città. È già disponibile sul
city hub canonico verso cui la leaf porta con la CTA, mentre la leaf conserva
offerte reali, datori, confronto tra città/professioni, benchmark, CTA e
breadcrumb. Di conseguenza la leaf non emette più il `FAQPage` generico del
hub. Il replay sullo stesso corpus porta la coorte italiana a **54,2 %** (en
59,1 %, de 59,1 %, fr 52,2 %), sopra il target senza spostare alcuna soglia;
il test `tests/profession-city-insights.test.ts` misura la relazione con/senza
payload. Il live scan ufficiale resta il controllo post-deploy:
`node scripts/ci/information-gain-live-scan.mjs --per-family=12`.

L'osservatore è `tests/profession-city-insights.test.ts`: due sorelle con dati
diversi producono blocchi diversi, una pagina senza dati non produce il blocco,
la leaf non duplica il contesto/FAQ del hub, i link puntano solo a coppie sopra
il floor e la coorte con il payload supera il 40 % mentre il controllo senza
payload resta sotto. Il corpus sintetico vale per la relazione con/senza
blocco, non per l'assoluto: `data/jobs.json` lo assembla la CI.

## I calcolatori di stipendio: le leve, non le cifre (#7385)

La più grande delle cinque famiglie qui sopra — 22 coorti su 37 — è stata
alzata per prima. Il difetto era quello descritto nella tabella: la pagina È
una combinazione RAL × figli × stato civile × regime frontaliero, quindi
**tutto ciò che la distingue dalle sorelle è numerico**, e i numeri sono
mascherati a `#` per costruzione. Su una coorte da 54 pagine (3 combinazioni ×
18 gradini di RAL) 36 non aggiungevano **una frase**.

`build-plugins/shared/scenarioLeverComparison.ts` fa per le combinazioni quello
che `nearestMunicipalityComparison.ts` fa per i comuni: i "vicini" qui sono le
combinazioni adiacenti — un figlio in più, l'altro stato civile, l'altro regime,
il gradino di RAL sopra e sotto — e la prosa non ripete le cifre, dice **quale
leva pesa di più, in che ordine, e di quante volte**. L'ordine delle leve e i
rapporti fra i loro pesi cambiano lungo la scala delle RAL, quindi cambiano in
PAROLE esattamente sull'asse su cui le sorelle si distinguevano solo in cifre.

Le fasce qualitative (`il doppio di quanto pesa`, `circa la metà`, `poco meno di
un punto percentuale`) sono grossolane di proposito: sono categorie di prosa,
non un modo di riscrivere un numero in lettere per aggirare la maschera — le
cifre restano in tabella, dove `distinctDataValues` le conta una volta sola.
Il titolo di sezione è **fisso per locale**: un `h2` che variasse per pagina
frantumerebbe la famiglia in coorti da una pagina, che il motore non punteggia,
cioè un IGS "risolto" facendo sparire la misura.

Effetto misurato il 2026-09-05 rendendo tutte le 432 combinazioni in tutti e
quattro i locali e ripassandole al motore (48 coorti, 12 per locale):

| | prima | dopo |
|---|---|---|
| coorte peggiore | 0,0 % | **6,5 %** |
| coorte migliore | 6,0 % | **19,4 %** |
| pagine a gain zero | fino a 36 su 54 per coorte | **0 ovunque** |

L'osservatore pre-merge è `tests/information-gain-salary-hub-floor.test.ts`,
che fa la stessa misura del gate ma sull'output del plugin, su tutti e quattro i
locali, con soglia 5,5 % (il misurato meno un punto, e comunque sopra il floor
5 % del gate).

### Limite della coorte italiana per RAL (#21481, 2026-12-20)

La coorte `it:/calcola-stipendio/stipendio-netto-~2dbb39` resta sotto
il target informativo del 40%. Dopo #22407 il renderer confronta già le
leve delle trattenute tra scenari. Una misura diagnostica sull'HTML fresco
restituisce una mediana del 7,04%; il live scan canonico ha misurato 11,3%
su 12 pagine, ma alcune erano servite dalla cache con la versione precedente.
Le due misure non sono quindi direttamente confrontabili; prima di attribuire
una variazione al renderer occorre verificare la versione servita.

Per aggiungere un fatto indipendente dalla simulazione a ogni fascia RAL
servirebbe una distribuzione empirica delle professioni e dei contratti in
quella fascia, accompagnata da campione e periodo di riferimento. Le mediane
per professione e cantone disponibili non descrivono tale distribuzione e non
consentono di ricostruirla: attribuire professioni o contratti a una fascia
senza quella fonte produrrebbe affermazioni non verificate. Il target del 40%
resta da rimisurare quando sarà disponibile un payload per pagina fondato su
questi dati; questa nota non dichiara il target raggiunto.

Dal 2 gennaio 2027 la pagina dice anche quali settori ticinesi pagano una cifra
vicina (#24466, mediane UST 2024): dal vivo la coorte è passata da 8,3% a 11,0%.
La issue #21481 si chiude quindi con il dato mancante, come prevede il suo
criterio, e la famiglia entra in `EXPLAINED_TARGET_GAPS`
(`scripts/ci/information-gain-live-scan.mjs`): lo scan passa alla famiglia
successiva invece di riaprire ogni giorno la stessa issue. Se la mediana scende
sotto 9,5% (11 meno la tolleranza) la famiglia torna in coda da sola; floor,
tolleranza e target non cambiano. Quando il dato arriva, la riga si toglie.

## Cosa è cambiato con #7594 — la prima famiglia a payload numerico

`build-plugins/shared/peerCohortComparison.ts` dice dove la pagina sta nella
classifica della sua coorte su UNA cifra reale, con i vicini **nominati**. È
arrivato con `/premi-cassa-malati/` (#7594, sotto il contenitore #7386); le
altre tre famiglie a payload numerico lo adottano nelle rispettive issue
(#7593 dogane, #7595 aziende-che-assumono, professione × cantone).

È lo stesso movimento di `nearestMunicipalityComparison.ts` con una relazione
di vicinato diversa. Quelle famiglie sono luoghi e il vicino si calcola con
`haversineKm`; qui la pagina è una cella di una griglia — un cantone × una
fascia d'età — e non ha coordinate. Il vicino è la riga accanto nella
classifica.

Perché sopravvive alle maschere: la n. 1 azzera le cifre, la n. 2 azzera i token
identitari **della pagina stessa**, mai quelli delle sorelle. Il nome del vicino
resta in piedi, e la FINESTRA attorno alla riga corrente è diversa per ogni
pagina della coorte per costruzione.

Per i premi: metrica = premio mediano della fascia d'età, coorte = gli altri
cantoni con dati per quella fascia, rango 1 = premio più basso.

Tre scelte che non sono di stile:

- **Una finestra, non una classifica intera.** La pagina portava una tabella di
  tutti i 26 cantoni, **identica byte per byte** su tutte le pagine di una
  fascia d'età, cioè il blocco più grande della pagina con gain zero: è il
  difetto `RELATED.slice(0, N)` che #5107 ha tolto agli articoli e #5002 a
  quattro famiglie comunali. Quella tabella è stata **sostituita** dalla
  finestra; la classifica completa resta sull'hub radice
  (`renderRootHubPage`), che è la pagina il cui mestiere è quello, e la foglia
  ci tiene un link.
- **La finestra da sola non bastava.** Le righe della tabella sono celle sotto
  i 25 caratteri di `MIN_SEGMENT_CHARS`, quindi non contano come prosa: della
  finestra sopravvive alla misura **una** frase, quella che nomina i due
  cantoni vicini, e la famiglia si fermava a 4,2 %. La riga di provenienza
  porta perciò anche la cassa più economica e la più cara del cantone per
  quella fascia — nomi che cambiano di cantone in cantone e che la maschera
  n. 2 non tocca, letti da `perInsurer` e non composti. Con quella: 5,6 %.
- **La cifra che ordina dev'essere stabile fra i deploy.** Il blocco emette
  link interni. Ogni ordinamento rompe i pari merito su `key`, e il rango si
  conta come «quanti sono strettamente avanti», mai come indice dell'array:
  senza, l'HTML emesso — e con esso il grafo dei link — si rimescolerebbe a
  ogni build.

Osservatori: `tests/peer-cohort-comparison.test.ts` fissa le due proprietà che
fanno funzionare il blocco — la prosa di due pagine sorelle della stessa coorte
dev'essere DIVERSA, e l'HTML dev'essere identico a parità di dati comunque
siano ordinate le righe in ingresso. `tests/information-gain-families-floor.test.ts`
misura la famiglia pre-merge sull'output del plugin e sul dataset reale
(`data/health-premiums/2026.json`), con la soglia pinnata al misurato meno un
punto.

## Le settimanali «aziende che assumono»: le città pari (#7595)

La leaf `/aziende-che-assumono/<città>/<settimana>/` è una cella di griglia —
una città × una settimana — e tutto ciò che la distingueva dalle sorelle era un
conteggio: annunci attivi, aziende, variazione sulla settimana prima. Dopo la
maschera n. 1 non restava niente che appartenesse alla pagina: coorte
`it:/aziende-che-assumono/~23cba1`, **4,6 % di mediana su 33 pagine**, sotto il
floor del 5 %.

`build-plugins/shared/peerCohortComparison.ts` è il modulo condiviso delle
quattro famiglie a payload numerico: i "pari" di una pagina sono le righe
accanto alla sua nella classifica della coorte, e il blocco le **nomina**. È il
nome di una sorella a sopravvivere alla maschera n. 2, che folda solo i token
identitari della pagina corrente — la stessa proprietà su cui poggia
`nearestMunicipalityComparison.ts`.

Il punto meccanico, valido per tutte e quattro le famiglie: dentro un segmento
solo i NOMI possono differire fra sorelle, perché ogni cifra diventa `#`.
Quindi differenzia solo un segmento che porta **più nomi in un ordine
specifico della pagina**: «davanti in classifica, nell'ordine: A, B, C» è
diverso su ogni pagina della coorte, mentre «A, due posizioni davanti, sei
annunci in più» collassa sulla stessa stringa mascherata per ogni pagina che ha
A davanti. Per questo la prosa emette i due roster (chi sta davanti, chi sta
dietro) come frasi separate, non una riga di tabella per pari: le celle della
tabella stanno sotto i 25 caratteri di `MIN_SEGMENT_CHARS` e non contano.

Sulla griglia città × settimana la misura è:

| | prima | dopo |
|---|---|---|
| mediana IGS, pagine live (`it`, 33 pagine) | 4,6 % | — (si misura al prossimo deploy) |
| mediana IGS, fixture deterministica (36 pagine) | 2,7 % | **6,7 %** |

L'hub regionale `ticino` non riceve il blocco: è la **somma** delle sue città,
quindi metterlo in classifica con loro gli darebbe il primo posto per
costruzione e non direbbe niente. Le sue pagine fanno coorte a parte, sotto il
`MIN_COHORT_PAGES = 12` del gate.

L'osservatore pre-merge è la famiglia `aziende-che-assumono` in
`tests/information-gain-families-floor.test.ts` (soglia 5,7 %, il misurato meno
un punto) più `tests/weekly-employers-peer-comparison.test.ts`, che fissa le tre
proprietà da cui la misura dipende: il blocco nomina le sorelle, dice cose
diverse a due sorelle della stessa settimana, ed è deterministico (emette link
interni: un ordinamento instabile rimescolerebbe il link graph a ogni build, e
i pareggi fra città con lo stesso numero di annunci sono la norma).

## Il residuo del 2026-10-02: cinque famiglie, venti coorti

Run 36977215802 di `audit-dist-from-run.yml` (deploy 36949104680, dist
completo, `sampleRate` 1): 328 coorti gated, **20 sotto il floor**, nessuna in
inventario. Il report strutturato (`dist/audit-reports/information-gain.json`
dell'artifact) le scompone in cinque famiglie di template; ognuna aveva già nel
repo il dato che la distingue, e il renderer non lo leggeva.

| famiglia | coorti | prima | dopo | cosa entra nella pagina |
|---|---|---|---|---|
| scheda valico `/guida-frontaliere/tempi-attesa-dogana/<id>/` (+ en/de/fr) | 7 | 0 % | 23,1-33,3 % | registro del valico (`data/borderCrossings.ts`), suggerimento tradotto (`border.tips.*`), i tre valichi più vicini dello stesso tratto — `shared/borderCrossingGuideDetail.ts` |
| archivio mensile `/traffico-dogane/<id>/<YYYY-MM>/` (+ en/de/fr) | 4 | 4,2-4,6 % | 25,0-29,0 % | giorni della settimana ordinati, giorno peggiore e migliore, confronto col mese prima, gli altri valichi dello stesso mese — `borderWaitArchiveInsights.ts` |
| hub cantonale `/premi-cassa-malati/<cantone>/` (+ en/de/fr) | 4 | 2,3-2,6 % | 12,2-13,1 % | la mediana adulti e l'aumento sull'anno prima fra i 26 cantoni, con i vicini nominati; le tre casse più economiche e più care — `renderCantonNationalComparison` |
| glossario localizzato `/{en,de,fr}/…/<termine>/` | 3 | 0 % | 27-29 % | definizione, esempio e nomi del termine nelle altre lingue, dalle stringhe del glossario SPA (`glossary.terms.*`) — `shared/glossaryTermDetail.ts` |
| professione × San Gallo `/de/arbeit-st-gallen-*`, `/en/jobs-st-gallen-*` | 2 | 4,3-4,8 % | +4,5 punti | lo stesso mestiere negli altri cantoni, i datori con più annunci in prosa — `professionCantonLandings.ts` |

Come sono misurati i «dopo». Premi e archivio: rendendo la famiglia intera dal
dataset reale del repo (`data/health-premiums/`, `data/border-wait-history/`)
e passandola al motore — la stessa misura del gate, prima del deploy. Scheda
valico e glossario escono da `buildPage()` di `staticPagesPlugin.ts`, che non è
richiamabile da solo: sono misurati innestando il blocco nel corpo delle pagine
LIVE del 2026-10-02 (una pagina per locale, rietichettata su ogni valico o
termine), e la tecnica riproduce esattamente gli `skeletonHash` della run
(`~4c9404`, `~dec86c`, `~5c23ce`, …) e il loro 0 % prima del blocco.
Professione × San Gallo: corpus sintetico, perché `data/jobs.json` lo assembla
la CI; vale il delta, non l'assoluto.

L'osservatore pre-merge è `tests/information-gain-remainder-families.test.ts`:
per ogni famiglia la mediana resta sopra la soglia pinnata (misurato meno un
punto) E la stessa composizione senza il blocco resta sotto il floor, così
svuotare il blocco fa diventare rosso il test.

Due note per chi rifà la misura:

- Le quattro coorti in inventario `it:~1fd95f`, `en:~bdfe66`, `de:~4c9404`,
  `fr:~9706c6` («tempi di attesa alla dogana») sono lo stesso template delle
  schede valico qui sopra, non `/traffico-dogane/`: dopo il deploy
  `recoveredCohorts` le segnalerà, e le righe vanno tolte su un replay
  full-dist che lo confermi.
- San Gallo fa coorte a sé per due proprietà del motore, non del contenuto: il
  token `st` sta sotto i 3 caratteri e non viene mascherato (l'`<h1>` cambia
  scheletro), e lo split di frase a `(?<=[.!?])\s+` spezza «Kanton St. Gallen»
  in due segmenti. Non è stato toccato niente del motore: la coorte è stata
  alzata dando alle pagine un contenuto che le distingue.

## La catena automatica

Il gate su `dist/` risponde a «l'emissione si è rotta?» e blocca. Non risponde
alle due domande che fanno **migliorare** il meccanismo: quale famiglia è la
peggiore fra quelle che passano, e se una famiglia dell'inventario è risalita.
Per quelle c'è `information-gain-scan.yml`, cron giornaliero alle 05:25 UTC.

```
information-gain-scan.yml  (cron 05:25 UTC + workflow_dispatch)
  │  scripts/ci/information-gain-live-scan.mjs
  │    misura per intero le sitemap fino a 40 URL; sulle famiglie più grandi
  │    campiona 12 URL LIVE, un locale solo, equispaziati; nessun build/dist/npm ci
  ↓
  │  scripts/ci/information-gain-loop-issues.mjs
  │    tre bucket → tre issue diverse, con la misura DENTRO
  ↓
issue-triage  (job `sweep`, cron 17 */4 — vedi sotto)  →  agent:fix-queued
  ↓
issue-fix  →  PR  →  pr-review-loop  →  auto-merge-on-lgtm
  ↓
deploy  →  post-deploy-validate-dist.yml  (il gate che blocca)
  ↓
information-gain-scan, il giorno dopo: rimisura e CHIUDE la issue
```

Non c'è un fixer nuovo: le issue sono scritte nella forma che il ciclo autonomo
di questo repo già consuma.

### Il primo salto passa dallo sweep, non dall'evento

Le issue le apre `GITHUB_TOKEN`, e GitHub non fa scattare `issues:[opened]` per
gli eventi generati da quel token (anti-ricorsione). Quindi il salto
scan → triage **non** è event-driven: lo prende il job `sweep` di
`issue-triage.yml`, cron `17 */4 * * *`, che esiste esattamente per questo —
il suo commento nomina «TUTTI i monitor di fallimento». Latenza massima del
primo salto: quattro ore.

Non è un difetto da aggirare con un PAT: un PAT qui darebbe un trigger
immediato in cambio di un'identità diversa sulle issue e di un secret in più in
un workflow che non ne ha nessuno. Su un ciclo giornaliero quattro ore non
cambiano niente.

### I tre bucket

| bucket | quando | cosa chiede | effetto sul gate |
|---|---|---|---|
| `regression` | coorte fuori inventario sotto il floor, o coorte in inventario peggiorata oltre 1,5 punti | dare alle pagine un elemento proprio | torna verde da sé |
| `ratchet` | coorte **in** inventario ora sopra il floor | togliere la riga da `KNOWN_LOW_GAIN_COHORTS` | **si stringe** |
| `opportunity` | coorte sopra il floor ma sotto il 40 % — solo la peggiore, una alla volta | migliorare il payload | nessuno |

Il bucket `ratchet` è la metà auto-migliorante: è l'unico modo in cui
l'inventario scende, e prima esisteva solo come riga stampata in un log.

`opportunity` esce **una alla volta**, la peggiore: è una coda di
miglioramento, e una coda che apre dieci issue al giorno viene silenziata.

### Le tre scelte che tengono il ciclo silenzioso quando deve

- **Esce sempre 0.** Un cron rosso su una metrica di contenuto è un cron che
  qualcuno silenzia, perché nessuna PR può farlo tornare verde. Il gate che
  blocca resta quello su `dist/`.
- **Titoli senza numeri, etichetta della coorte per prima.** `createGithubIssue`
  dedupa sui primi 60 caratteri: una percentuale nel titolo aprirebbe una issue
  nuova a ogni run, e un'etichetta non in testa farebbe deduplicare due
  famiglie diverse l'una nell'altra.
- **`consecutiveGate: 2` sulle regressioni.** Fra il merge e le pagine servite
  c'è un deploy: una singola run che vede l'HTML vecchio è lo stato normale
  subito dopo una fix, non una regressione.

### Auto-chiusura

Ogni coorte misurata in una run e **non** nel proprio bucket vede la issue
corrispondente risolta. È la metà che rende il ciclo chiuso: senza, resterebbero
issue che nessuno chiude — la classe di difetto di #5437, un titolo che promette
un auto-resolve inesistente. L'unica eccezione voluta: la issue di
`opportunity` si chiude solo quando la coorte **raggiunge** il target, non
quando un'altra famiglia diventa la peggiore, altrimenti il lavoro in corso
verrebbe chiuso sotto i piedi di chi lo sta facendo.

### Allargare la copertura

`MONITORED_SITEMAPS` in `information-gain-live-scan.mjs`. Sono dichiarate a mano
e non derivate da `sitemap.xml`: quell'indice elenca ~60 sitemap, in gran parte
hub singoli, feed e archivi, dove «questa pagina ripete le sorelle?» non è una
domanda con una risposta — e campionarle tutte sarebbe ~700 richieste al giorno
per non misurare niente.

La soglia di 40 URL per la copertura completa è un limite di carico, non una
soglia editoriale. È necessaria perché la quota di segmenti page-specific non è
invariante al sotto-campionamento: sulla stessa emissione live del 2026-10-14 la
coorte Germania misurava 36,0 % sul vecchio slice (7 leaf coortizzate su 12 URL)
e 40,0 % sulle 22 leaf della popolazione completa. Con l'inventario di quel
giorno la regola aggiunge 40 GET totali (124 → 164); le famiglie da 70-538 URL
restano campionate.

Provarlo senza toccare niente:

```bash
gh workflow run information-gain-scan.yml --ref main -f dry_run=true
# oppure in locale, che è la stessa cosa senza le issue:
node scripts/ci/information-gain-live-scan.mjs --per-family=12 --out=verdict.json
node scripts/ci/information-gain-loop-issues.mjs --verdict=verdict.json --dry-run
```

## Rifare la misura

Sul dist di una build (il modo canonico, quello che gira in CI):

```bash
node scripts/audit-information-gain.mjs path/to/dist
# oppure dentro il giro unico:
node scripts/audit-all.mjs --audits=information-gain --dist=path/to/dist
```

Su un campione live, quando non c'è un dist a portata di mano — è così che è
stata presa la baseline qui sopra. Serve un albero di file **identico a
`dist/`** (`<path>/index.html`), perché l'auditor deriva locale e coorte dal
percorso:

```bash
# 12 URL equispaziati da una sitemap, scaricati in un albero dist-like
curl -s https://frontaliereticino.ch/sitemap-comuni-fiscale.xml \
  | grep -o '<loc>[^<]*</loc>' | sed 's/<[^>]*>//g' \
  | awk 'NR%6==1' | head -12 \
  | while read -r u; do
      rel=$(echo "$u" | sed 's#https://frontaliereticino.ch/##; s#/$##')
      mkdir -p "sample/$rel" && curl -sL -o "sample/$rel/index.html" "$u"
    done
node scripts/audit-information-gain.mjs sample
```

Attenzione a due cose che falsano la misura:

- **Mescolare i locali** in un campione piccolo. Frasi in lingue diverse non si
  somigliano mai, quindi ogni pagina risulta unica e la coorte segna ~100 %.
  L'auditor separa per locale da sé, ma un campione di 12 URL sparsi su quattro
  locali lascia tre pagine per coorte, sotto la soglia di gating.
- **Campionare con `head -N` sulla sitemap.** Le prime N URL di una sitemap
  sono ordinate, quindi sono la stessa provincia o lo stesso cantone: la coorte
  che ne esce non è la famiglia.

## Se devi alzare il gain di una famiglia

Nell'ordine, dal più efficace al meno:

1. **Dagli un payload che solo noi abbiamo.** Offerte reali, snapshot di dati
   nostri, il confronto con i vicini. È ciò che porta i profili datore a 50 %.
2. **Togli i blocchi identici su ogni pagina.** Contano nel denominatore e non
   nel numeratore: rimuoverne uno alza il gain due volte.
3. **Fai dire alla prosa i numeri della pagina**, con i nomi delle entità
   coinvolte. «La differenza rispetto a Cairate vale circa 22 € l'anno» è
   page-specific; «confronta almeno tre comuni» è template.

Ciò che **non** funziona, ed è il motivo per cui la metrica maschera i numeri:
allungare il testo, riscrivere lo stesso contenuto con parole diverse,
aggiungere una sezione uguale su tutte le pagine.

## Ciò che la metrica non misura

- **Unicità rispetto al resto del web.** La coorte è il nostro sito. Una
  famiglia può segnare 50 % qui e ripetere quello che dicono i primi dieci
  risultati di Google. Serve un confronto SERP, che non è automatizzabile da
  qui.
- **Verità dei contenuti.** È coperta altrove
  (`audit-article-factuality.mjs`, `audit-articles-factcheck.mjs`).
- **Esperienze dirette, interviste, commenti di esperti.** La issue le chiede e
  restano da raccogliere: non sono generabili, e generarle sarebbe fabbricare
  testimonianze. Nessuno script in questo repo può chiuderle.
pagine. L'osservatore in `tests/information-gain-families-floor.test.ts` pinna
il target della issue a 40 % senza modificare il floor generale del gate. Il
comando live ufficiale resta
`node scripts/ci/information-gain-live-scan.mjs --per-family=12` e va
ricontrollato dopo il deploy.
