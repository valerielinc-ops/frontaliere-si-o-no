# Cloudflare zone rules — `frontaliereticino.ch` (zone `435c32ec15993fe826d2bb5eb62d3d43`)

Tracking doc for zone-level Cloudflare **Cache Rules** / **Cache Response Rules**
/ **Response Header Transform Rules** that are applied directly via the
Cloudflare API. The CDN
cache rules below remain foreign rules documented here; the apex security rules
and `cdn-assets-revalidate` are managed idempotently by
`scripts/cf-locale-failover-setup.mjs`.
Added for issue #3216 item 3: two `cdn.frontaliereticino.ch/assets/early-boot.js`
rules existed live with no in-repo record. While auditing them, a third
rule in the same response-headers ruleset (`cdn-assets-revalidate`) was found
to have the same gap — included below for completeness so this doc reflects
the zone's actual state, not just the two rules named in the issue.

Query current state with (needs `CF_API_TOKEN`, e.g. via
`node scripts/load-rc-env.mjs`):

```bash
ZONE=435c32ec15993fe826d2bb5eb62d3d43
curl -s -H "Authorization: Bearer $CF_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/zones/$ZONE/rulesets/<ruleset_id>" | jq
```

## Ruleset `d738dd4c3c32463ba40f1ac6bdd74d78` — phase `http_request_cache_settings`

Rule 1 (`locale-shard-failover-cache`) and rule 2 (`it-apex-html-cache`) are
managed by `scripts/cf-locale-failover-setup.mjs` — see that script for
purpose/rollback. Rule 3 is the subject of this doc:

> **Zone-wide purge removed, 2026-08-05 (#5162).** `it-apex-html-cache` used to
> run a 24h `override_origin` edge TTL, refreshed after every deploy by
> `purge_everything` in `post-deploy-validate-live.yml`. That purge is ZONE-wide
> and this zone also carries the R2 CDN, so every deploy wiped a cache measured
> at **96.0% hit / 1,497,318 req per 23h** in order to refresh the apex, measured
> at **19.2% hit / 570,021 req**. The CDN never needed it — `/assets/` freshness
> comes from the targeted per-key purge (`scripts/ci/purge-changed-cdn-assets.mjs`).
> Refilling the wiped cache drove ~60k origin fetches into R2 in 23h against a 7d
> edge TTL, 277 of which failed as edge-synthesised 502s: the whole
> `cloudflare-5xx` asset family. A purge also *deletes* the copy `serve_stale`
> would need, which is why #5158 measured `staleRescuable = 0`.
> Apex freshness is now the bounded `APEX_EDGE_TTL_SECONDS` (300s) edge TTL, with
> no purge. Guarded by `tests/cf-zone-purge-blast-radius.test.ts`.

> ⚠️ **Rule ORDER in this phase is load-bearing, and `early-boot-js-bypass-cache`
> currently loses.** In `http_request_cache_settings` a later matching rule
> overrides an earlier one. Live order is `early-boot-js-bypass-cache` at index 2
> and `cdn-r2-passthrough-cache` (`cache: true`, matches *every* cdn path except
> `/cdn-build-id.txt`) at index 4 — so the bypass documented below is overridden.
> Verified 2026-08-05: `GET https://cdn.frontaliereticino.ch/assets/early-boot.js`
> returns `cf-cache-status: HIT`, not `BYPASS`. The version-skew self-heal window
> this rule exists to close is therefore **not** closed. Tracked separately from
> #5162 — fixing it means moving the bypass after the passthrough rule, which
> changes a rule the failover script only partly owns.
> (Note when probing: use `GET`. `curl -I` sends `HEAD`, which Cloudflare never
> serves from cache — every path reports `DYNAMIC` and the reading is worthless.)

### `early-boot-js-bypass-cache`

- **Rule id:** `856ceaeb0c354cdfba01c3e162762ab8`
- **Expression:** `(http.host eq "cdn.frontaliereticino.ch" and http.request.uri.path eq "/assets/early-boot.js")`
- **Action:** `set_cache_settings` → `cache: false` (bypass CF edge cache entirely)
- **Applied:** 2026-07-01 (PR #3208, alongside the version-skew self-heal
  script)
- **Purpose:** `early-boot.js` (`build-plugins/constants.ts` →
  `EARLY_BOOT_CONTENT`, emitted by `build-plugins/staticScriptsPlugin.ts`) is
  the pre-module bootstrap script that registers the cross-chunk
  version-skew self-heal listeners on every static SEO page. Its filename is
  **stable** (not content-hashed), so a normal CDN edge cache would keep
  serving a stale copy for up to a day after a deploy — during that window a
  browser could load an *old* self-heal script that lacks a fix for a
  *newly introduced* skew signature (this is literally how issue #3216 item 1
  happened: a fix landed in `resilientImport.ts` but the stale cached
  early-boot.js kept serving the pre-fix pattern list). Bypassing the edge
  cache for this one path means the origin (GitHub Pages) is hit on every
  request, shrinking the stale-self-heal-script window to ~0 at the CDN
  layer. Pairs with the `early-boot-js-no-cache` response-header rule below,
  which does the same for the *browser* cache.
- **⚠️ This rule was silently overridden for an unknown period, fixed 2026-08-05
  (#5176).** In `http_request_cache_settings` every matching rule applies in
  order and a **later rule wins**. `cdn-r2-passthrough-cache` (`cache: true`)
  matches every CDN path and is *appended* by
  `scripts/cf-locale-failover-setup.mjs` (`rules.push(desired)` when the rule is
  not already present), so it landed at index 4 — after this one at index 2 —
  and its `cache: true` beat this `cache: false`. Measured live:
  `GET https://cdn.frontaliereticino.ch/assets/early-boot.js` returned
  `cf-cache-status: HIT`, not `BYPASS`, so the stale-self-heal window this rule
  exists to close was open the whole time.
  The fix is an **exclusion, not a reordering**: `cdn-r2-passthrough-cache` now
  excludes `/assets/early-boot.js` (the same shape as its existing
  `/cdn-build-id.txt` exclusion), which makes this the only rule matching that
  path regardless of index. Reordering would have been one dashboard edit away
  from silently reverting, since the order is only a side effect of
  append-on-create. Guarded by `tests/cdn-zone-rule-invariants.test.ts`.
  *When probing this by hand, use `GET`* — `curl -I` sends `HEAD`, which
  Cloudflare never serves from cache, so every path misreports `DYNAMIC`.
- **Rollback:** delete rule `856ceaeb0c354cdfba01c3e162762ab8` from ruleset
  `d738dd4c3c32463ba40f1ac6bdd74d78` (leaves rules 1-2 untouched):
  ```bash
  curl -s -X DELETE \
    -H "Authorization: Bearer $CF_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/zones/435c32ec15993fe826d2bb5eb62d3d43/rulesets/d738dd4c3c32463ba40f1ac6bdd74d78/rules/856ceaeb0c354cdfba01c3e162762ab8"
  ```
  Effect of rollback: `early-boot.js` falls back to the zone's default edge
  cache behavior — re-introduces the stale-self-heal-window this rule closes.
  Only roll back if the bypass itself is causing a problem (e.g. origin
  overload from every SEO-page load re-fetching early-boot.js); the origin is
  static GitHub Pages, so this is not expected to matter in practice.

### `fonts-long-browser-ttl`

- **Rule id:** `9ecdce037b004ef79665463893132a91`
- **Expression:** `(http.host eq "frontaliereticino.ch" and starts_with(http.request.uri.path, "/fonts/"))`
- **Action:** `set_cache_settings` → `edge_ttl` + `browser_ttl` `override_origin` 2592000 (30d)
- **Purpose:** stable-named first-party `woff2`/`ttf` get a 30-day cache instead
  of the origin's 600s (issue #3533). Safe to override here — unlike
  `/assets/*`, a font file's bytes do not change per deploy.

### `cdn-r2-passthrough-cache` (managed by `scripts/cf-locale-failover-setup.mjs`)

- **Rule id:** `0c83f11bdd424cf28d7dabaf637ba525`
- **Expression:** `(http.host eq "cdn.frontaliereticino.ch" and http.request.uri.path ne "/cdn-build-id.txt")`
- **Action:** `set_cache_settings` → `cache: true`, `edge_ttl: {mode: respect_origin}`,
  `browser_ttl: {mode: respect_origin}`
- **THE LOAD-BEARING FACT:** because the edge TTL *respects origin*, the
  `Cache-Control` written onto each R2 object by
  `scripts/lib/deploy-it-pages-prep.sh` `_r2_sync` **is** the Cloudflare edge
  TTL. `cdn-assets-revalidate` below rewrites only what the *browser* sees, in a
  later phase — it has no effect on how long the edge holds its own copy. The
  two are independent knobs and are deliberately different values.
- **Origin note:** `cdn.frontaliereticino.ch` is an **R2 bucket custom domain**
  (bucket `frontaliere-cdn`, proxied `CNAME → public.r2.dev`; confirm with
  `GET accounts/{account}/r2/buckets/frontaliere-cdn/domains/custom`). It is
  *not* the GitHub Pages repo of the same name — several triage passes on the
  `cloudflare-5xx` issues assumed Pages and reasoned from the wrong origin.
- **Why the stable root aliases must never be `immutable`:** the compatibility
  aliases and fast-published article data keep stable, non-content-hashed names
  whose bytes can change under the same URL. With `respect_origin`, an
  `immutable` root object meant the edge could serve one build's chunk for up to
  a year — the cross-chunk version skew behind #5062/#4644. Root aliases now
  ship `public,max-age=600,must-revalidate`; the separately published article
  data keys use `public,max-age=300,must-revalidate`. The executable graph is
  copied under `/assets/releases/<BUILD_ID>/`, where the URL is build-scoped and
  `public,max-age=31536000,immutable` is safe. The deploy still purges exactly
  the keys it re-uploaded (`scripts/ci/purge-changed-cdn-assets.mjs`) for fast
  convergence, but module coherence no longer depends on that purge being
  atomic across mutable names. Guarded by `tests/cdn-asset-cache-headers.test.ts`.
- **Rollback:** managed by `scripts/cf-locale-failover-setup.mjs` — re-run that
  script to restore, do not hand-edit.

## Ruleset `http_response_cache_settings` — managed rules

### `it-apex-html-stale-failover` (managed by `scripts/cf-locale-failover-setup.mjs`)

- **Expression:** successful, queryless `GET` responses whose request matches
  the IT/apex cache selector and whose `content-type` contains `text/html`.
- **Action:** `set_cache_control`, removing `s-maxage` only from Cloudflare's
  internal view and setting `stale-if-error=86400` plus
  `stale-while-revalidate=86400` there. `cloudflare_only: true` leaves the
  browser-facing Cache-Control unchanged.
- **Purpose:** the apex Cache Rule stores 200 HTML for 300s, but the origin's
  `s-maxage` otherwise forces a synchronous successful revalidation when that
  copy expires. During the intermittent GitHub Pages 5xx window, Google could
  receive the error instead of the last known-good page. This rule lets
  Cloudflare serve that cached 200 while the origin recovers; 3xx–5xx origin
  responses are still not stored by the request-side Cache Rule.
- **Rollback:** managed by `scripts/cf-locale-failover-setup.mjs` — remove the
  managed rule from the source and redeploy the setup, rather than editing the
  phase by hand.

## Ruleset `http_request_firewall_custom` — managed rules

### `unidentified-scripted-traffic-challenge` (managed by `scripts/cf-locale-failover-setup.mjs`)

- **Expression:** apex requests with an empty User-Agent or the literal UA
  `node`, excluding paths that start with `/disiscrivi-`.
- **Action:** managed challenge
- **Purpose:** filter unidentified scripted traffic while allowing registered
  unsubscribe endpoints to work from mail clients that cannot solve a browser
  challenge. The Worker proxies only the registered paths, and their
  Cloud Function handlers still validate signed credentials before changing
  subscription state. This exemption bypasses this challenge only; other
  Cloudflare security checks remain in effect.
- **Rollback:** remove the `/disiscrivi-` path exclusion from
  `MANAGED_FIREWALL_RULES` and rerun the setup script.

### `locale-bot-throttle-noindex-scrapers` (managed by `scripts/cf-locale-failover-setup.mjs`)

- **Expression:** the managed block is the OR of the crawler-bot condition on
  `frontaliereticino.ch` and `(http.host eq "cdn.frontaliereticino.ch" and
  starts_with(http.request.uri.path, "/assets/") and
  ends_with(http.request.uri.path, ".map"))`.
- **Action:** block
- **Purpose:** production builds no longer emit public Vite source maps, but
  the R2 asset sync is additive and an older `.map` object can remain until
  the owner-gated janitor removes it. Keeping the CDN path in this existing
  block closes the source disclosure immediately without adding a sixth rule
  to a zone whose five-rule limit already includes two foreign rules. Normal
  JavaScript/CSS delivery is untouched.
- **Observability trade-off:** the normal public build leaves PostHog browser
  error stacks minified because its source maps are deliberately not uploaded
  to the CDN. If private symbolication is required, create a short-lived
  `PUBLIC_SOURCEMAPS=1` artifact for the symbolication workflow and keep its
  maps out of the public R2 sync.
- **Rollback:** revert the combined expression in
  `MANAGED_FIREWALL_RULES` and rerun the setup script. A map object can then be
  removed separately through the owner-gated CDN janitor.

## Ruleset `ea906d4f1c7d46f099ad16c15864896b` — phase `http_response_headers_transform`

### `cdn-assets-revalidate` (managed by `scripts/cf-locale-failover-setup.mjs`)

- **Rule id:** `593219bc66044a4ca3e571a2e522703a`
- **Expression:** `cdn.frontaliereticino.ch`, path under `/assets/`, excluding the
  prefixes in `CDN_BROWSER_LONG_CACHE_PREFIXES`: `/assets/releases/`,
  `/assets/gtag-init-`, `/assets/adsense-loader-`, `/assets/partnerize-tag-`,
  `/assets/site-support-`, `/assets/meta-pixel-base-code-`.
- **Action:** rewrite response header `Cache-Control: public, max-age=600, must-revalidate`
- **Applied:** 2026-06-25; exclusions added 2026-10-31.
- **Purpose:** stable-named chunks change bytes under the same URL (see
  `stable-asset-names.test.ts`), so `max-age=600, must-revalidate` caps the
  browser's staleness at 10 minutes and forces a conditional GET afterwards.
- **Why the exclusions:** the rule used to match every `/assets/*` path. Once the
  executable graph moved to `/assets/releases/<BUILD_ID>/`, R2 and the edge held
  those objects as immutable (`age: 6055` on a GET, 2026-10-31) while the browser
  was told 600 s: every repeat visit revalidated the whole module graph. A release
  URL and a `<name>-<content-hash>.js` loader can never change bytes, so they keep
  the header R2 stored. The stable aliases (`gtag-init.js`, ...) stay under the
  rule: the prefixes end in `-`. A hashed key uploaded before this change keeps
  its 600 s R2 header, the deploy now forces the small content-addressed batch
  and fast emitters refresh an existing hash when the probe sees stale metadata.
- **Live check:** `scripts/ci/assert-cdn-cache-policy.mjs` runs after the rule is
  applied in `deploy-worker.yml`. Measure with GET: HEAD always reports `DYNAMIC`.
- **Rollback:** remove the prefixes from `CDN_BROWSER_LONG_CACHE_PREFIXES` and
  rerun the setup script. Do not delete the rule: without it every stable alias
  takes R2's header directly, and the file has to keep matching `public/_headers`.

### `early-boot-js-no-cache`

- **Rule id:** `4209141be16e401d93b90340fcd94966`
- **Expression:** `(http.host eq "cdn.frontaliereticino.ch" and http.request.uri.path eq "/assets/early-boot.js")`
- **Action:** rewrite response header `Cache-Control: no-cache, must-revalidate`
- **Applied:** 2026-07-01 (PR #3208, same change as the cache-bypass rule
  above)
- **Purpose:** `early-boot-js-bypass-cache` (above) only stops the *CDN edge*
  from caching a stale copy — it says nothing about the requesting
  **browser**. Without this rule, `early-boot.js` would still match the
  broader `cdn-assets-revalidate` rule above (`max-age=600, must-revalidate`)
  and a browser could serve its own disk-cached copy for up to 10 minutes.
  Because this rule's expression is more specific (exact path match vs the
  `/assets/` prefix match above) it takes precedence for this one file,
  forcing `no-cache` — the browser must always revalidate (conditional GET)
  before reusing a cached copy, never serve it outright. Combined with the
  edge bypass, this makes `early-boot.js` effectively "always fresh" end to
  end.
- **Rollback:** delete rule `4209141be16e401d93b90340fcd94966` from ruleset
  `ea906d4f1c7d46f099ad16c15864896b`:
  ```bash
  curl -s -X DELETE \
    -H "Authorization: Bearer $CF_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/zones/435c32ec15993fe826d2bb5eb62d3d43/rulesets/ea906d4f1c7d46f099ad16c15864896b/rules/4209141be16e401d93b90340fcd94966"
  ```
  Effect of rollback: `early-boot.js` falls back to the `cdn-assets-revalidate`
  10-minute browser cache — reopens (a smaller version of) the same
  stale-self-heal-script window the edge-bypass rule closes.

### `apex-security-headers` (managed by `scripts/cf-locale-failover-setup.mjs`)

- **Rule id:** `7fa697e157b54c11bb179ad8c8086b94` (the existing live rule is
  migrated in place; Cloudflare may issue a new id if the ruleset is recreated)
- **Expression:** `(http.host eq "frontaliereticino.ch")`
- **Action:** rewrite response headers:
  - `Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; font-src 'self' data: https:; img-src 'self' data: blob: https:; media-src 'self' https://cdn.frontaliereticino.ch blob:; connect-src 'self' https: wss:; frame-src 'self' https:; worker-src 'self' blob:; manifest-src 'self'; form-action 'self' https:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; upgrade-insecure-requests`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(self)`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: SAMEORIGIN`
- **Purpose:** closes the live missing-CSP, missing-clickjacking-protection,
  and short-HSTS findings while preserving the site's first-party, consent,
  analytics, advertising, and CDN integrations. The scheme source is
  intentional: Partnerize selects a rotating hostname at runtime and the site
  has multiple user-triggered API integrations. A stricter host list requires a
  browser inventory plus a nonce/hash migration for existing inline scripts.
- **Not in the value:** `preload` is absent on purpose. The preload list is
  effectively one-way, so adding it needs a check against the authoritative DNS
  zone export, not only the public certificate logs. Ad-related permissions
  (`attribution-reporting`, `run-ad-auction`, ...) are absent so AdSense and
  Funding Choices keep their defaults.
- **Migration:** the script recognizes both previous descriptions (the one
  ending in `CSP/XFO deliberately excluded pending AdSense validation` and the
  one without Permissions-Policy) and replaces the rule in place while
  preserving every unrelated response-header rule.
- **Rollback:** run the previous version of
  `scripts/cf-locale-failover-setup.mjs`, or restore this rule's previous header
  values through the same read-modify-write path. Do not delete the whole
  response-header ruleset: it also owns the CDN cache-header rules above.

## Why these three matter together

`early-boot-js-bypass-cache` (edge) + `early-boot-js-no-cache` (browser) +
the underlying stable-filename build (no content hash on `early-boot.js`)
combine to make the version-skew self-heal script itself immune to the exact
staleness bug class it exists to recover *other* assets from — self-heal
logic that could itself go stale would be a silent single point of failure
for every static SEO page. `cdn-assets-revalidate` is the general-purpose
version of the same idea for every other `/assets/*` file, at a coarser
10-minute grain (fine for regular chunks, not fine enough for the one script
that has to detect skew involving those chunks in the first place).
