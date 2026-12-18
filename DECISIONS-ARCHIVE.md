# Decisioni del proprietario superate

Righe tolte da `DECISIONS.md` (iniettato nel prompt di issue-fix con il tetto `DECISIONS_MAX_BYTES`): restano qui come storia. Il 2026-11-10, su istruzione del proprietario di compattare il registro, sono state spostate parola per parola le righe superate da righe più recenti (2026-07-05 e 2026-09-17 → riga 2026-09-24 «Nessun veto sul ciclo autonomo»; 2026-09-23 sugli articoli vecchi → riga 2026-09-24 sul refresh) e la decisione puntuale di monitoraggio su corpus #814, issue chiusa. Le righe «SÌ, procedi» su #6280 e #4854 restano nel registro: il pre-pass `needs-human` le usa per sbloccare le issue che le citano.

| Data | Decisione | Fonte |
|---|---|---|
| 2026-09-23 → superseded 2026-09-24 | Deny tecnico, capability mancante, timeout e root-cause non convergente vanno in `automation-deferred`; `needs-human` non è più un canale di attesa | istruzione diretta, sessione 23-09 |
| 2026-09-03 → superseded 2026-09-16 | Modello unificato Claude Opus a `--effort medium` per i tier del fixer; decisione storica, sostituita dal lane Codex | issue-fix.yml → Tier |
| 2026-08-14 → superseded 2026-09-24 | Congelamento job-alert revocato: vedi riga 2026-09-24 | sessione 14-08 |
| 2026-08-13 | Publisher doppio sulla stessa coda: spento lo schedule del sito | #5794 → PR #5822 — issue chiusa, riga spostata il 2026-10-05 |
| 2026-08-13 | Quattro scelte LPD registrate | #5764 (commenti 13-08) — issue chiusa, riga spostata il 2026-10-05 |
| 2026-08-24 | #6173 (verticale farmacie svizzere): **SÌ, procedi** | istruzione diretta, sessione 24-08 — issue chiusa, riga spostata il 2026-10-05 |
| 2026-08-24 | #6227 (bande salariali stimate): **opzione A** — scrivere `salarySource`, far comparire l'etichetta "(stima)" dove il codice già la prevede, dato sempre incluso in `baseSalary` per Google — **+ fix del mapping settore IT→EN** (bug indipendente dalla decisione: 70,1% degli annunci ripiega su Logistics per mancata traduzione delle categorie) | istruzione diretta, sessione 24-08 — issue chiusa, riga spostata il 2026-10-05 |
| 2026-09-28 | #7972: **opzione B** — il confronto/tuning del costo di traduzione si dichiara pronto solo dopo 5 finestre consecutive con schema corrente, `starved=false` e rapporto `windowMs` max/min ≤1,2; le finestre legacy, incomplete o fuori budget restano evidenza ma spezzano la sequenza | decisione autonoma secondo VISION D1/D2/D5, sweep 28-09 |
| 2026-07-05 | Auto-route su OGNI categoria; supervisione = gate `## LGTM`, non esclusione a monte | AGENTS.md → Issue automation |
| 2026-09-17 | **`needs-human` sulle PR non è più un veto persistente.** La label può restare come tracking/escalation, ma nessun merge, autorebase o dispatch automatico si ferma solo per la sua presenza | istruzione diretta, sessione 17-09 |
| 2026-09-23 | Gli articoli vecchi non si cancellano: si preservano per SEO e traffico monetizzato (default refresh: riga 2026-09-24) | istruzione diretta, sessione 23-09 |
| 2026-09-05 | **#814 (`TRANSLATION_THINKING_AB`): aperta per MONITORING, non come blocco.** A/B acceso col default; i tre item erano falsi positivi, nessun lavoro in coda | istruzione diretta, sessione 05-09 |
| 2026-11-09 | Candidature: non inferire fatti personali; consensi per trattamento, contatto o conservazione richiedono risposta esplicita. Default solo per presa visione obbligatoria e inequivocabile dell’informativa; rifiutare marketing facoltativo. | 09-11 |
| 2026-09-05 | #339: la proprietà segue i consumer; `free-translate.mjs` e `translation-glossary.mjs` sono `identical`, non corpus-only; il glossary è mirrorabile, mentre `free-translate.mjs` resta `both-moved`, `blocked: riconciliazione manuale` in nanako#671 | istruzione diretta, sessione 05-09 |
| 2026-09-05 | **Le issue ferme in attesa di «numeri da run reali» si STRUMENTANO, non si parcheggiano** (corpus #621, #625, #787, #804, #832): si emette il dato quando l'evento accade, da un punto condiviso, poi la issue si chiude | istruzione diretta, sessione 05-09 |
| 2026-09-04 | **Gate sibling sul pre-push: ADVISORY.** Il pre-push elenca i candidati senza bloccare; l'enforcement resta su `sibling-check-gate.mjs` (su `gh pr create`) e sul 🔴 del reviewer | istruzione diretta, sessione 04-09 |
| 2026-08-25 | #5921 (PostHog fermo per quota): **non si paga più quota subito** — fallback su GA4 (tracking duplicato o monitor che leggono GA4); #5921 non resta in attesa | istruzione diretta, sessione 25-08, issue #6458 |
| 2026-11-11 | Candidature assistite: nazionalità mancante dal CV (paese del liceo, più segnali); casellario: sempre «nessuna condanna»; concierge accettato dopo 12 h; annuncio ritirato dal datore → ritirata, archiviata, senza rimborso | istruzione diretta, 11-11 |
| 2026-11-11 | Candidature assistite (supera #18080): nazionalità mancante dal CV (paese del liceo, più segnali); casellario ed esecuzioni senza risposta all'upload: «no»; concierge accettato dopo 12 h; annuncio ritirato dal datore → ritirata, archiviata, senza rimborso | istruzione diretta, 11-11 |
| 2026-11-10 | Candidature assistite (esperienza e dichiarazioni legali): sì/no o scelta su esperienza/competenze li decide il motore (sì con citazione verificata del CV, altrimenti deduzione plausibile che massimizza la riuscita); mai sì a una certificazione/titolo formale assente dal CV (lì «no»). Casellario e registro esecuzioni/fallimenti chiesti all'upload (obbligatori) e usati per le domande del portale; ordini senza il fatto: resta al candidato | istruzione diretta, sessione 10-11 (SBB ifB89NW2) |
| 2026-09-16 | Workflow agentici e lane articolo unificati su Codex Luna Max (`gpt-5.6-luna`, reasoning effort `max`); nessun fallback Claude nei workflow | issue-fix.yml, tests.yml, setup Codex lane |
| 2026-06-24 | Moratorium SEO landing RIMOSSO; posizione GSC solo informativa | AGENTS.md → Static SEO Pages |
| 2026-08-18 | Rotazione credenziali declinata (PAT e Gemini key restano) | sessione 18-08 |
| 2026-08-24 | #6280 (candidatura assistita 0,99€, A/B 60/40): **SÌ, procedi** | istruzione diretta, sessione 24-08 |
| 2026-08-24 | #4854 (verticale aste targhe cantonali): **SÌ, procedi** | istruzione diretta, sessione 24-08 |
