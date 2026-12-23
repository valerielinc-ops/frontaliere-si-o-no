# robots.txt: le ragioni delle regole

`public/robots.txt` è un file pubblico e contiene solo direttive. Le spiegazioni
stanno qui. Le regole sono provate da `tests/robots-txt-groups.test.ts`, che legge
il file come un crawler conforme (RFC 9309).

## Un solo gruppo per tutti i crawler accolti

Un crawler obbedisce soltanto al gruppo più specifico che lo nomina e ignora
`User-agent: *` (RFC 9309 §2.2.1). Fino a ottobre 2026 ogni bot accolto aveva il
proprio gruppo `Allow: /`, che annullava in silenzio ogni `Disallow` scritto per
`*`: `/cerca-lavoro-ticino/?q=infermiere` era leggibile da Googlebot, Bingbot,
GPTBot e ClaudeBot. Per accogliere un bot nuovo aggiungi una riga `User-agent:` al
gruppo condiviso, mai un gruppo a parte, e non lasciare righe vuote nel gruppo.

I crawler dell'IA (OpenAI, Google, Anthropic, Perplexity, Apple, Cohere, Meta,
You.com, Common Crawl, Mistral, Brave, Phind, Exa, Diffbot, iask, Kagi) sono
accolti in modo esplicito: citano i contenuti del sito.

**SemrushBot** è accolto dal 22-07-2026 per decisione del proprietario. robots.txt
non conosce gli indirizzi IP: il limite vero sta in Cloudflare
(`TRUSTED_CRAWLER_IP_RANGES` in `scripts/cf-locale-failover-setup.mjs`), che lascia
passare solo l'intervallo pubblicato da Semrush.

## Percorsi esclusi e riammessi

- `/cdn-cgi/` è infrastruttura di Cloudflare, link email protetti compresi, non
  contenuto del sito: <https://developers.cloudflare.com/fundamentals/reference/cdn-cgi-endpoint/>.
- `/*?q=*` e `/*&q=*` sono le ricerche interne degli annunci. Bloccate qui, non
  vengono scaricate e nessun segnale della pagina può essere letto: il canonical
  aiuta solo i link visti altrove.
- `/.well-known/search` è la ricerca pubblica per gli agenti (convenzione «Search
  for Agents» di Cloudflare) ed è fatta per ricevere `?q=`. Vince la regola più
  lunga (RFC 9309 §2.2.2), quindi questo `Allow` batte `/*?q=*` solo per quel
  percorso.
- `llms.txt`, `llms-full.txt`, `llms-index.txt` e `/.well-known/llms.txt` sono i
  file di testo per i sistemi di IA.

## Crawler bloccati

- **Amazonbot** e **Bytespider**: nessuna visibilità nella ricerca o nelle risposte
  dell'IA per questo pubblico. Bytespider spesso ignora robots.txt: il blocco vero è
  la regola WAF di Cloudflare (`scripts/cf-locale-failover-setup.mjs`).
- **AhrefsBot, DotBot, MJ12bot, BLEXBot, DataForSeoBot, serpstatbot**: strumenti SEO
  di terzi, senza visibilità né visite. I crawler di verifica pubblicitaria (IAS,
  proximic) restano ammessi.
- **Baiduspider**: decisione del proprietario del 30-10-2026, nessun pubblico di
  lingua cinese. Il volume lo ferma la regola all'edge.
- **CorsairBot**: crawler non identificato.

## Sitemap

`Sitemap:` vale per tutto il file, ovunque si trovi (RFC 9309 §2.2.4). Non c'è una
riga `Host:`: è un'estensione di Yandex e l'host canonico lo impone il 301 all'edge.

- `sitemap.xml` è l'indice della build. Le sue sotto-sitemap non si elencano qui: un
  elenco a mano invecchia (#4413).
- `sitemap-news.xml` resta esplicita, perché la scoperta di Google News è un
  meccanismo a parte (`tests/sitemap-news-canonical.test.ts`).
- `sitemap-cantons.xml` è un secondo indice, pubblicato dal corpus e servito dal
  Worker: gli indici non si annidano.
- `sitemap-blog.xml` e `sitemap-blog-ch.xml` coprono gli articoli nelle quattro
  lingue con gli hreflang. Le porta anche l'indice (verificato dal vivo il
  2026-12-23): la riga ripetuta non cambia nulla per i motori.
