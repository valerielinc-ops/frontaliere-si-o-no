# Worker dei clic nelle email

`click.frontaliereticino.ch` è l'host che Maileroo mette in ogni link tracciato.
Il Worker `frontaliere-click-redirect` risponde subito con il redirect quando la
destinazione è una pagina di `https://frontaliereticino.ch` e inoltra il clic a
Maileroo in sottofondo. Aperture, link esterni e tutto il resto passano a
Maileroo senza modifiche.

## Accendere, spegnere, controllare

Dalla root del workspace, con le variabili di Remote Config caricate
(`source bin/rc-env.sh`):

```bash
node frontaliere-si-o-no/scripts/cf-click-worker.mjs status
node frontaliere-si-o-no/scripts/cf-click-worker.mjs on
node frontaliere-si-o-no/scripts/cf-click-worker.mjs off   # ritorno indietro
```

- `on` crea la route `click.frontaliereticino.ch/*` e mette il record DNS dietro
  il proxy di Cloudflare. Il record resta lo stesso CNAME verso
  `click.maileroo.net`.
- `off` toglie la route, e da quel momento risponde di nuovo solo Maileroo, poi
  riporta il record a «solo DNS». Gli indirizzi dei link non cambiano mai, quindi
  le email già spedite funzionano in entrambi gli stati.
- Il deploy (`.github/workflows/deploy-click-worker.yml`) aggiorna solo il codice
  e non tocca route e DNS.

## Da sapere

- Con il proxy attivo il CNAME non si vede più da fuori. Se Maileroo ricontrolla
  il DNS può segnare il record di tracciamento come mancante
  (`dns_records.tracking_record.created` in `GET /v1/domains/<id>`) e tornare a
  scrivere i link nuovi su `click.maileroo.net`: funzionano, senza il redirect
  veloce.
- Il certificato di `click.` servito da Maileroo si rinnova passando da
  `/.well-known/acme-challenge/`, che il Worker inoltra con il nostro host. Prima
  di un `off` a distanza di mesi controlla che sia ancora valido:
  `openssl s_client -connect click.maileroo.net:443 -servername click.frontaliereticino.ch`.
- Niente log: i link portano i codici di accesso automatico. Le richieste a
  Maileroo si contano, senza URL, in `workersSubrequestsAdaptiveGroups` (GraphQL
  Analytics di Cloudflare).
