# Recupero organico a 30, 60 e 90 giorni

Il monitor SEO CTR archivia ogni domenica il file GSC `gsc-recovery-scorecard.json` per 90 giorni. La proprietà dominio usa la ricerca Web e le date di Search Console in America/Los_Angeles. Il report confronta gli ultimi 28 giorni finalizzati con i 28 precedenti e con il 10 novembre–7 dicembre 2026. Il riferimento iniziale GSC è conservato in `scripts/data/seo-recovery-launch-20261207.json` per restare riproducibile oltre la conservazione di Google. La verifica richiede giorni Google finali per entrambe le finestre mobili.

Il riferimento dal 9 settembre al 6 ottobre era 68.230 clic Web, poi scesi a 42.658. Al giorno 30 verificare i controlli e la domanda stagionale. Al giorno 60 il traguardo proposto è 49.051 clic e al giorno 90 è 55.444. Il recupero completo richiede 68.230 clic. Per dichiarare una successiva crescita controllare due periodi senza sovrapposizione sopra quel valore.

## Lettura e riproduzione

Dalla root, con le credenziali di sola lettura configurate, scegliere un file nuovo. L’opzione `--as-of` limita la ricerca dell’ultima finestra alla data indicata, secondo lo stato di finalizzazione restituito da Google al momento della richiesta. L’artifact conserva le finestre esatte misurate in ciascun run.

```sh
REPORT_DIR="$(mktemp -d)"
npx --no-install tsx scripts/seo-recovery-scorecard.mjs --out "$REPORT_DIR/gsc.json"
npx --no-install tsx scripts/seo-recovery-scorecard.mjs --private-ga4 --out "$REPORT_DIR/operatore.json"
```

Il primo comando legge solo Search Console. Il secondo usa anche GA4 e aggiunge sessioni organiche e passaggi al datore per 100 sessioni degli stessi percorsi, con le flotte automatiche escluse. Le date coincidono sui calendari delle due proprietà. Un passaggio al sito di candidatura è un evento `job_apply_handoff`. Il rapporto resta nullo quando mancano sessioni o la qualità GA4 è insufficiente. Conservare l’output GA4 in un file privato.

I totali Web e JOB_LISTING sono due interrogazioni della proprietà. Per ciascuna query monitorata confrontare `domainQueries`, calcolato su tutta la proprietà, e `pageQueries`, limitato alle URL del pilota. Una query assente nelle righe pubblicate da Google resta sconosciuta. Per esempio, un aumento sulla guida ai codici e un calo sulla pagina delle aliquote possono lasciare invariati i clic complessivi della query. Verificare il saldo prima di attribuire crescita all’intervento.

## Decisione di estensione

Registrare a ogni rilascio data di pubblicazione, URL, query e controllo. Per cuochi, infermieri, autisti ed EOC i due riferimenti candidati sono le pagine ostetrica e case anziani. Prima di usarle verificare che la modifica non abbia raggiunto anche il loro template e confrontare volume, posizione, lingua e disponibilità di offerte. Scegliere un altro controllo se questi criteri differiscono.

Almeno 28 giorni completi dopo il rilascio confrontare ogni pilota con il suo controllo e con un periodo precedente senza sovrapposizione. Procedere sui successivi tre datori o professioni se la crescita percentuale dei clic supera quella del controllo, il saldo delle query sul dominio cresce e i passaggi al datore per 100 sessioni restano almeno al livello iniziale. Con denominatore nullo, dati mancanti, controllo contaminato o traffico troppo scarso per una decisione attendibile, proseguire la misurazione.
