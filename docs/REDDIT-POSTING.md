# Reddit Posting

Codice per la pubblicazione su Reddit di **offerte di lavoro** e **articoli del blog**, in parallelo all'esistente automazione Facebook e LinkedIn.

> **Stato: solo bozze.** Non è configurata alcuna strada approvata di pubblicazione automatica su Reddit. La richiesta di accesso alla Data API è stata negata il 2026-08-24 e il publisher classico resta fail-closed. Il publisher via Data API può essere riattivato solo dopo una nuova approvazione scritta di Reddit, con il marker previsto e credenziali valide; una decisione del proprietario da sola non concede accesso alla piattaforma. Un meccanismo diverso richiederebbe una valutazione separata e le autorizzazioni specifiche previste dalla piattaforma. Le sezioni seguenti documentano il codice presente in repo, non un servizio attivo.

## Panoramica

Il codice è predisposto per due tipi di contenuto su community Reddit (senza accesso approvato nessuno dei due viene pubblicato):

- **Offerte di lavoro** — un workflow giornaliero (`reddit-jobs-daily-schedule.yml`) seleziona alcune offerte non ancora pubblicate e, solo con accesso approvato, le posta su Reddit a basso volume.
- **Articoli del blog** — al termine di un deploy `workflow_dispatch` che ha generato un nuovo articolo, lo step "Post to Reddit Communities" in `post-deploy-publish.yml` invoca il publisher dell'articolo (bloccato senza approvazione), agganciato come gli step Facebook e LinkedIn (stessa condizione `if:`, stessi argomenti posizionali).

Si rapporta al workflow Facebook così: condivide lo stesso punto di ancoraggio (post-deploy per gli articoli, schedule giornaliero per i job), lo stesso meccanismo di caricamento segreti (`load-rc-env.mjs` da Firebase Remote Config) e lo stesso pattern di ledger committato su `main` con resolver dei conflitti. La differenza fondamentale è che **Reddit non ha scheduling lato server**: se un publisher con accesso approvato viene abilitato, invia subito; il volume è deliberatamente basso (default 2/run) per rispettare le regole anti-spam delle community. Oggi la pubblicazione resta disabilitata.

## Architettura / file coinvolti

| File | Ruolo |
|------|-------|
| `scripts/lib/reddit-client.mjs` | Client OAuth2 di Reddit: grant via refresh-token (preferito) con fallback al password-grant per "script app"; token endpoint in Basic-auth; header `User-Agent` obbligatorio. |
| `scripts/lib/reddit-templates.mjs` | Builder dei post in italiano (offerte e articoli); quando il copy pack è valido applica hook/CTA, disclosure e link tracciato. |
| `data/reddit-subreddits.json` | Configurazione dei subreddit: `displayName`, `topics`, `allowsAutomation`, `flairId`, `flairText`, `rulesUrl`, `minPostIntervalHours`, `notes`, più `routing` per `jobs`/`articles`. Solo `frontaliere` (community propria) ha `allowsAutomation: true` di default; `FrontaliereTicino` è un secondo canale proprio pronto da attivare. |
| `scripts/post-to-reddit.mjs` | Pubblicazione di un singolo **articolo**. CLI: `node scripts/post-to-reddit.mjs <article-id> <article-url> <og-title> <og-description> [category] [--dry-run]`. Soft-fail (exit 0). |
| `scripts/schedule-reddit-jobs-daily.mjs` | Pubblicazione giornaliera delle **offerte**. Env: `REDDIT_JOB_VOLUME` (default 2), `REDDIT_POST_DELAY_MS` (default 5000), `DRY_RUN`. Aggiorna `data/reddit-posted-jobs.json`. |
| `scripts/lib/resolve-reddit-posted-jobs-conflict.mjs` | Merge-driver per risolvere i conflitti git sul ledger (unione per job id). |
| `.github/workflows/reddit-jobs-daily-schedule.yml` | Cron giornaliero (`45 13 * * *`) + `workflow_dispatch` che lancia lo scheduler dei job. |
| `.github/workflows/post-deploy-publish.yml` | Contiene lo step "Post to Reddit Communities" per gli articoli (dopo lo step LinkedIn). |
| `data/reddit-posted-jobs.json` | Ledger dei job già pubblicati (dedup per id). |
| `data/reddit-posted-articles.json` | Ricevute articolo per subreddit, con ID/URL del post e attribuzione del copy Codex; deduplica i rerun per coppia articolo/subreddit e il workflow post-deploy lo committa con resolver dei conflitti. |

## Setup OAuth Reddit (passi manuali)

Da eseguire soltanto dopo una nuova approvazione esplicita e scritta di Reddit.

1. Vai su <https://www.reddit.com/prefs/apps> ed esegui il login con l'account che pubblicherà.
2. Crea una nuova app:
   - **script app** — più semplice, adatta al password-grant; ottieni `client_id` (la stringa sotto il nome dell'app) e `client_secret`.
   - **web app** — necessaria se vuoi usare il refresh-token grant (consigliato per non memorizzare la password).
3. Annota `client_id` e `client_secret`.

### Due modalità di autenticazione

- **Refresh token (preferito).** Esegui una volta il flusso OAuth2 di una "web app" per ottenere un `refresh_token` con gli scope `submit` + `identity`. Il client lo usa per ottenere access token freschi senza esporre la password.
- **Password grant (fallback per "script app").** Il client autentica con `REDDIT_USERNAME` + `REDDIT_PASSWORD`. Funziona solo per le "script app" e con account senza 2FA (o usando una app-password).

### Header User-Agent (OBBLIGATORIO)

Reddit **rifiuta** le richieste senza un `User-Agent` descrittivo e univoco. Formato richiesto:

```
platform:appid:version (by /u/username)
```

Esempio:

```
node:frontaliereticino-poster:1.0.0 (by /u/iltuousername)
```

### Parametri Remote Config da impostare

Imposta questi parametri in Firebase Remote Config (i secret con prefisso `SERVER_` non vengono mai esposti al client; vedi `scripts/load-rc-env.mjs`):

| Parametro RC | Env var | Tipo |
|--------------|---------|------|
| `REDDIT_DATA_API_APPROVED` | `REDDIT_DATA_API_APPROVED` | switch: `true` solo dopo approvazione esplicita scritta di Reddit |
| `REDDIT_CLIENT_ID` | `REDDIT_CLIENT_ID` | client-visible |
| `SERVER_REDDIT_CLIENT_SECRET` | `REDDIT_CLIENT_SECRET` | secret |
| `REDDIT_USERNAME` | `REDDIT_USERNAME` | client-visible |
| `SERVER_REDDIT_PASSWORD` | `REDDIT_PASSWORD` | secret |
| `SERVER_REDDIT_REFRESH_TOKEN` | `REDDIT_REFRESH_TOKEN` | secret |
| `REDDIT_USER_AGENT` | `REDDIT_USER_AGENT` | client-visible |

## Regole delle community & anti-spam

- **Regola 9:1 di Reddit.** L'autopromozione deve restare minoritaria: per ogni post promozionale dovresti avere ~9 contributi non promozionali (commenti, risposte, contenuti utili). Spammare offerte/link viola questa regola e porta a shadowban o ban.
- **La maggior parte dei subreddit vieta lo spam di offerte.** Community come r/Ticino, r/Svizzera, r/italiansinswitzerland proibiscono il posting automatico di annunci e richiedono l'**approvazione dei moderatori**. Per questo `allowsAutomation` è `false` di default su tutti i subreddit tranne la nostra community **r/frontaliere** (safe-by-default: il routing abilita solo la nostra community finché un umano non ottiene il permesso dei mod altrove). Anche **r/FrontaliereTicino** è di nostra proprietà ed è già presente nel routing come secondo canale, ma lasciato `allowsAutomation: false` finché non si decide di usarlo.
- **Nessuno scheduling lato server.** Reddit non offre code di pubblicazione programmata: con accesso approvato lo script pubblica **subito**, a basso volume (default 2/run) e con un `REDDIT_POST_DELAY_MS` (default 5000 ms) tra un post e l'altro.

### Abilitare un subreddit di terze parti (passi manuali)

1. Contatta i moderatori del subreddit e chiedi il permesso esplicito di pubblicare offerte in automatico.
2. Ottieni l'eventuale **flair** richiesto dal subreddit (molte community impongono un flair specifico per gli annunci di lavoro).
3. Recupera il `flairId` (e l'eventuale `flairText`): di solito va scoperto manualmente tramite l'API dei flair del subreddit o chiedendolo ai mod.
4. In `data/reddit-subreddits.json` imposta `allowsAutomation: true` per quel subreddit e compila `flairId`/`flairText` e `rulesUrl`.
5. Aggiungi il subreddit alle liste `routing.jobs` e/o `routing.articles` secondo i `topics`.

## Gestire una community propria (r/frontaliere)

Il canale sicuro e controllato è un subreddit di nostra proprietà:

1. Il subreddit **r/frontaliere** è già stato creato dal nostro account, che ne è moderatore (esiste anche **r/FrontaliereTicino**, secondo canale).
2. Definisci regole e flair coerenti con i contenuti (offerte + articoli).
3. È l'unico subreddit con `allowsAutomation: true` di default. Il ruolo di moderatore e questo flag non autorizzano l'accesso alla Data API: senza approvazione di Reddit non si pubblica in automatico.
4. Mantieni un rapporto sano contenuti utili / promozioni anche qui, per far crescere la community e non scoraggiare gli iscritti.

## Logging / tracking

- **Ledger dei job e degli articoli.** `data/reddit-posted-jobs.json` deduplica i job per id; `data/reddit-posted-articles.json` deduplica gli articoli per coppia id/subreddit. Entrambi conservano il **reddit post id** restituito dall'API e i dati di attribuzione del copy.
- **Resolver dei conflitti.** `scripts/lib/resolve-reddit-posted-jobs-conflict.mjs` unisce le entry per coppia id/subreddit quando un altro commit aggiorna il ledger su `main` mentre il workflow è in corso. Senza di esso il push fallirebbe e il ledger andrebbe fuori sincrono rispetto a ciò che è stato realmente pubblicato. Il workflow lo invoca via `git-push-with-retry.sh --in-place-resolver-cmd`.

## Esecuzione

**Esegui sempre prima un dry-run.**

Offerte (scheduler):

```bash
DRY_RUN=1 node scripts/schedule-reddit-jobs-daily.mjs
# volume personalizzato e delay:
DRY_RUN=1 REDDIT_JOB_VOLUME=1 REDDIT_POST_DELAY_MS=5000 node scripts/schedule-reddit-jobs-daily.mjs
```

Articolo singolo:

```bash
node scripts/post-to-reddit.mjs <article-id> <article-url> "<og-title>" "<og-description>" <category> --dry-run
```

Come li lanciano i workflow GitHub Actions:

- **Offerte** — `reddit-jobs-daily-schedule.yml` gira ogni giorno alle `45 13 * * *` (UTC) e si può lanciare a mano via `workflow_dispatch` scegliendo `volume` (1/2/5) e `dry_run` (true/false). Esegue `load-rc-env.mjs` → `assemble-jobs-dataset.mjs --stats` → `schedule-reddit-jobs-daily.mjs`, poi committa `data/reddit-posted-jobs.json`.
- **Articoli** — lo step "Post to Reddit Communities" in `post-deploy-publish.yml` parte solo dopo un deploy `workflow_dispatch` con un nuovo articolo e metadata live verificati (stesse condizioni di FB/LinkedIn). È `continue-on-error: true`: un errore Reddit non blocca il deploy.

## Template di esempio (italiano)

**Post-offerta** (titolo + corpo markdown), come generato dal builder:

```
Titolo:
[Lavoro] Operatore di produzione — Chiasso (TI) | Frontalieri Ticino

Corpo:
**Operatore di produzione** a **Chiasso (TI)**.

- 💼 Contratto: tempo pieno
- 📍 Sede: Chiasso, Canton Ticino
- 💰 Salario indicativo: da definire con l'azienda

Dettagli e candidatura 👉 https://frontaliereticino.ch/offerte/operatore-di-produzione-chiasso

*Annuncio pubblicato per i lavoratori frontalieri in Ticino.*
```

**Post-articolo** (titolo + link), come generato dal builder:

```
Titolo:
Richiesta Permesso G passo dopo passo nel 2026 — guida aggiornata

Link:
https://frontaliereticino.ch/blog/richiesta-permesso-g-step-by-step-2026
```

## Limitazioni note

- **Access token a vita breve (~1 h).** Il client deve rinnovarlo a ogni run; con il password-grant questo richiede credenziali valide, con il refresh-token grant richiede un `REDDIT_REFRESH_TOKEN` non revocato.
- **Rischio anti-spam / ban.** Volume alto, mancato rispetto della regola 9:1 o posting in subreddit non consenzienti possono portare a shadowban o ban dell'account.
- **Nessuno scheduling nativo.** Quando un publisher approvato è abilitato, Reddit non accoda i post: il throttling è solo client-side (volume basso + delay). Oggi la pubblicazione resta disabilitata.
- **Dipendenza dall'approvazione dei mod.** L'espansione oltre r/frontaliere richiede il permesso esplicito dei moderatori di ogni subreddit.
- **Approvazione Data API: richiesta negata il 2026-08-24.** Le credenziali da sole non autorizzano l'accesso. `getAccessToken()` e `submitPost()` restano fail-closed finché `REDDIT_DATA_API_APPROVED=true` non viene impostato dopo una nuova approvazione esplicita e scritta di Reddit. Non impostare il marker sulla base della sola disponibilità di token o credenziali.

  Questa riga è la ragione per cui il verdetto del canale Reddit in `scripts/lib/social-readiness.mjs` è `path-refused` e non `awaiting-external-approval`: le due cose si gestiscono in modo opposto — su una si aspetta, sull'altra si cambia strada.

  **Nessuna strada alternativa è configurata.** Il canale resta in sola preparazione di bozze. Il publisher via Data API richiede nuova approvazione scritta di Reddit, marker e credenziali valide; una decisione del proprietario da sola non abilita la Data API. Un meccanismo diverso può essere valutato solo separatamente, con le autorizzazioni specifiche previste dalla piattaforma.

  Gli script OAuth classici (`scripts/post-to-reddit.mjs`, `scripts/schedule-reddit-jobs-daily.mjs`, `scripts/lib/reddit-client.mjs`) **restano in repo**: per riattivarli servono l'approvazione scritta di Reddit, il marker `REDDIT_DATA_API_APPROVED=true` e credenziali valide in Remote Config. Le sole credenziali non bastano.
- **Flair id da scoprire manualmente.** I `flairId`/`flairText` richiesti da molte community vanno recuperati a mano e inseriti in `data/reddit-subreddits.json`.
