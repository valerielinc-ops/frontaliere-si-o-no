# Compila candidatura

Estensione Chrome della coda delle candidature assistite. Quando il portale di
un datore rifiuta l'invio del robot (per esempio il reCAPTCHA invisibile di
JOIN), Valerie invia la candidatura dal proprio browser: l'estensione apre il
portale, compila ogni passaggio con i dati che il robot aveva già preparato,
allega CV e lettera, va avanti da sola e si ferma sulla pagina finale con il
pulsante d'invio evidenziato. **L'invio lo premi tu**: è quel clic che rende la
candidatura tua e non di un robot, ed è ciò che il controllo anti-robot del
portale chiede. Appena il portale conferma, l'ordine viene segnato come
inviato nella coda e il cliente riceve l'email di conferma.

## Installazione (una volta)

1. Dal checkout del sito, sul Mac: `scripts/assisted-application/extension-sync.sh install`.
   Copia l'estensione in `~/Library/Application Support/Frontaliere/compila-candidatura`
   (un'altra cartella come argomento, se la preferisci) e la tiene allineata a
   `main` ogni 15 minuti con un launch agent (`ch.frontaliere.compila-candidatura-sync`,
   log in `~/Library/Logs/frontaliere/compila-candidatura-sync.log`). Non in
   Documenti, Scrivania o Download: macOS non lascia scrivere lì un launch agent.
2. Apri `chrome://extensions` e accendi **Modalità sviluppatore** (in alto a
   destra). Deve restare accesa: senza, Chrome spegne l'estensione quando si aggiorna.
3. Premi **Carica estensione non pacchettizzata**; nella finestra premi
   ⇧⌘G, incolla `~/Library/Application Support/Frontaliere/compila-candidatura`
   e scegli quella cartella.
4. Ricarica la coda delle candidature: il pulsante **Compila con l'estensione**
   compare sugli ordini che il robot ti ha passato.

## Aggiornamenti

Non serve premere **Ricarica**. Dopo un merge su `main`, entro 15 minuti il
launch agent copia i file nuovi nella cartella. Entro un minuto l'estensione se
ne accorge e si ricarica da sola, ma mai mentre sta compilando un ordine: aspetta
che il portale abbia confermato, oppure due ore se la compilazione è stata
lasciata a metà. La coda già aperta riceve il collegamento nuovo senza
ricaricare la pagina.

## Uso

1. In coda, sull'ordine in «presa in carico», premi **Compila con l'estensione**.
2. Si apre il portale in una nuova scheda: l'estensione compila e va avanti da
   sola (in basso a destra vedi a che punto è; **Ferma** la interrompe).
3. Sulla pagina finale premi il pulsante evidenziato. Se il portale mostra un
   CAPTCHA visibile, risolvilo tu. Se poi chiede di verificare l'indirizzo
   email (JOIN), non serve fare nulla: la coda prende il link arrivato
   sull'alias dell'ordine e l'estensione lo apre in una nuova scheda.
4. Alla conferma del portale l'ordine passa a «inviata» da solo, anche se la
   versione dell'estensione non aveva riconosciuto il pulsante finale. Se
   la coda non conferma l'aggiornamento, l'estensione riprova; in coda c'è
   sempre **Segna come inviata** come recupero manuale.

Se l'annuncio apre il modulo in una nuova scheda (Coop: «Jetzt bewerben» porta
a SAP SuccessFactors), l'estensione segue quella scheda e continua lì; ignora
«Später bewerben», che salva l'annuncio e non avvia la candidatura. Sui portali
con account (SuccessFactors: Hirslanden, Coop) l'estensione gestisce anche la
registrazione: sulla pagina «crea account» scrive l'email dell'alias e una
password generata e conservata cifrata dalla coda (come per il robot: non la
vedi e non serve), poi evidenzia il pulsante. **Il CAPTCHA e il clic su «Crea
account» sono tuoi.** Subito dopo l'estensione aspetta la mail del portale
sull'alias dell'ordine e, a seconda del portale, apre da sola il link di
verifica in una nuova scheda oppure scrive il codice monouso e preme il
pulsante di conferma; sulla pagina successiva l'account risulta verificato
(sotto «Account sui portali» in coda). Serve la scheda admin della coda aperta
(è lei che custodisce account e password). Se l'alias ha già un account sul
portale con password sconosciuta, l'estensione lo dice: usa «Password
dimenticata» sul portale. Se la mail non arriva entro 6 minuti lo segnala. Con
un account già verificato fa un solo tentativo di accesso (mai ripetuto con una
password sbagliata). Sul modulo SuccessFactors apre i menu
«Bitte auswählen» e sceglie l'opzione quando è caricata, e scrive la data di
nascita nel suo campo calendario; le sezioni chiuse («Alle Abschnitte
einblenden») e il CV («Lebenslauf hochladen») restano a te.

## Cosa non fa

- Non preme mai il pulsante d'invio e non risolve CAPTCHA.
- Non inventa risposte: usa solo il «kit di compilazione» dell'ordine
  (`functions/src/assistedApplicationFillKit.js`), compresi i livelli di lingua,
  il titolo di studio e l'ultima posizione solo quando i dati del CV li
  confermano. Una posizione senza date confrontabili e un inquadramento che la
  candidata deve scegliere restano da compilare a mano.
- Gestisce le date di nascita divise in giorno, mese e anno e gli editor di
  testo ricco same-origin, come CKEditor. Se una risposta obbligatoria manca,
  si ferma in qualunque passaggio e la elenca nel riquadro.
- Non salva nulla su disco: il kit resta nella memoria della sessione del
  browser e sparisce alla chiusura.
