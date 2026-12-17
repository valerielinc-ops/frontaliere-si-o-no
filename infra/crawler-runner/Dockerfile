# Immagine dei crawler su Cloud Run Jobs (europe-west6): dipendenze e browser,
# NON il codice. Il codice dei crawler si clona a runtime allo SHA dell'ondata
# (crawler-entry.sh), cosi' l'immagine si ricostruisce solo se cambiano le
# dipendenze o i file qui sotto. Tag = primi 12 caratteri dello sha256 di
# package.json, package-lock.json, .npmrc e dei file di infra/crawler-runner
# copiati nell'immagine (Dockerfile compreso, quindi anche il digest della base).
#
# Contesto di build: infra/crawler-runner/build.sh prepara una cartella con
# questi file + package.json, package-lock.json e .npmrc del sito.
# Base fissata per digest (indice multi-architettura di node:22-bookworm-slim del 2026-12-14):
# un aggiornamento della base e' una modifica di questo file, quindi cambia il tag.
FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_OPTIONS="--disable-warning=DEP0040 --disable-warning=DEP0169" \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    TZ=UTC

# git/jq/curl/python3/ca-certificates/util-linux (flock) come richiesto dal
# launcher; `time` e procps per le misure di durata e memoria; gh serve a
# github-issue-creator.mjs e a git-commit-data.sh (stesso eseguibile dei runner);
# xvfb + xauth per `xvfb-run -a npm run jobs:update:alten|grace` (i membri con browser non headless):
# senza xauth `xvfb-run` esce con «xauth command not found» (C4 del 15-12-2026: alten, grace).
RUN apt-get update \
 && apt-get install -y --no-install-recommends git jq curl python3 ca-certificates util-linux time procps gnupg xvfb xauth \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update && apt-get install -y --no-install-recommends gh \
 && rm -rf /var/lib/apt/lists/*

# npm ci COMPLETO, devDependencies incluse: firebase-admin, jsdom, parse5,
# html-entities e unpdf sono devDependencies ma stanno nella chiusura di import
# dei crawler (SPEC P2 1.4).
WORKDIR /opt/site-deps
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund

# Chromium alla versione del lockfile (playwright 1.63.x), con le librerie di sistema.
RUN npx playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm/_logs

COPY crawler-entry.sh wave-state.mjs fs-trace.mjs runner-gaps.mjs console-ts.mjs redact-secrets.mjs /opt/crawler-runner/
RUN chmod +x /opt/crawler-runner/crawler-entry.sh

WORKDIR /work
ENTRYPOINT ["/opt/crawler-runner/crawler-entry.sh"]
