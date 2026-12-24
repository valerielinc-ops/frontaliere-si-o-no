/**
 * Pagine della sezione video (`/video/` e `/video/<slug>/`), rese fuori dalla build da
 * `scripts/publish-video-pages.mjs` e servite dal Worker.
 *
 * Il layout sta in uno <style> della pagina e usa le variabili colore del sito: una classe Tailwind nuova
 * esisterebbe nel CSS solo dopo un deploy completo, e la sezione deve poter cambiare senza.
 * Le pagine non caricano l'app del sito: il suo router sostituirebbe con «Pagina non trovata» ogni percorso che il
 * bundle online non conosce. Barra in alto e piè di pagina sono quindi HTML statico con le classi del sito.
 * Le parole chiave per Google sono nel testo vero: titolo, riassunto e la trascrizione scena per scena.
 */
import { asyncCssLink } from './htmlTemplate';
import { SECTION_LEGACY_TI_PATH } from './shared/cantonSection';
import { buildSeoPageHtml } from './shared/seoPageShell';

export const VIDEO_SITE_ORIGIN = 'https://frontaliereticino.ch';
export const VIDEO_INDEX_PATH = '/video/';
const INDEX_TITLE = 'Video per frontalieri in Ticino';
const INDEX_LEDE = 'Fisco, permessi e dogane spiegati in meno di un minuto, con il testo e le fonti.';
const INDEX_DESCRIPTION = 'Video brevi per frontalieri in Ticino su fisco, permessi, lavoro e dogane: ognuno con il testo completo e la fonte da controllare.';
const AI_NOTE = 'Voce e montaggio generati con l’intelligenza artificiale a partire dalla fonte indicata.';

export interface VideoSection {
  /** Il titolo mostrato a schermo in quella scena; assente se la scena è solo parlata. */
  readonly heading?: string;
  readonly text: string;
}

export interface VideoPageEntry {
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  /** ISO 8601 con fuso. */
  readonly publishedAt: string;
  readonly durationMs: number;
  readonly videoUrl: string;
  readonly posterUrl: string;
  /** Anteprima orizzontale 1200×630 per i social; assente finché il publisher non l'ha caricata. */
  readonly socialImageUrl?: string;
  readonly width: number;
  readonly height: number;
  readonly sourceUrl: string;
  readonly sourceLabel: string;
  readonly sections: readonly VideoSection[];
}

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c] as string));

export const videoPagePath = (slug: string): string => `${VIDEO_INDEX_PATH}${slug}/`;

const dayLabel = (iso: string): string => new Intl.DateTimeFormat('it-CH', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Zurich',
}).format(new Date(iso));

const shortDay = (iso: string): string => new Intl.DateTimeFormat('it-CH', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Zurich',
}).format(new Date(iso));

const seconds = (ms: number): number => Math.max(1, Math.round(ms / 1000));

const isoDuration = (ms: number): string => {
  const total = seconds(ms);
  return `PT${total >= 60 ? `${Math.floor(total / 60)}M` : ''}${total % 60}S`;
};

const BRAND = 'Frontaliere Ticino';
const BRAND_MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="22" height="22" aria-hidden="true"><rect x="10" y="10" width="80" height="80" rx="16" fill="#1e293b"/><rect x="22" y="22" width="56" height="20" rx="4" fill="#94a3b8"/><rect x="22" y="52" width="24" height="24" rx="6" fill="#dc2626"/><path d="M34 58v12M28 64h12" stroke="white" stroke-width="3" stroke-linecap="round"/><rect x="54" y="52" width="8" height="24" fill="#16a34a"/><rect x="62" y="52" width="8" height="24" fill="white"/><rect x="70" y="52" width="8" height="24" fill="#dc2626"/></svg>';
/** Le stesse voci e gli stessi indirizzi della barra del sito. */
const SITE_TABS = [
  ['Lavoro', SECTION_LEGACY_TI_PATH.it],
  ['Calcolatore', '/'],
  ['Confronti', '/compara-servizi/cambio-franco-euro/'],
  ['Fisco &amp; Previdenza', '/tasse-e-pensione/'],
  ['Guida Pratica', '/guida-frontaliere/'],
  ['Vita Quotidiana', '/vivere-in-ticino/'],
] as const;
const FOOTER_LINKS = [
  ['Video', VIDEO_INDEX_PATH],
  ['Offerte di lavoro in Ticino', SECTION_LEGACY_TI_PATH.it],
  ['Chi siamo', '/chi-siamo/'],
  ['Metodologia', '/metodologia/'],
  ['Correzioni', '/correzioni/'],
  ['Contatti', '/contattaci/'],
  ['Privacy', '/privacy/'],
  ['Termini', '/termini-di-servizio/'],
] as const;

const HEADER_HTML = `<nav aria-label="Navigazione principale" class="vp-head bg-surface/95 border-b border-edge/50 shadow-sm"><div class="vp-bar">`
  + `<a href="/" class="flex items-center gap-3 no-underline" aria-label="${BRAND}"><span class="bg-surface p-2 rounded-xl ring-1 ring-edge flex">${BRAND_MARK}</span>`
  + `<span class="text-base sm:text-lg font-bold text-strong leading-none tracking-tight whitespace-nowrap">${BRAND}</span></a>`
  + `<div class="vp-tabs">${SITE_TABS.map(([label, path]) => `<a href="${path}" class="text-xs font-semibold text-subtle hover:text-strong no-underline whitespace-nowrap">${label}</a>`).join('')}</div>`
  + `</div></nav>`;
const FOOTER_HTML = `<footer class="border-t border-edge bg-surface"><div class="vp-foot"><nav aria-label="Informazioni sul sito">`
  + `${FOOTER_LINKS.map(([label, path]) => `<a href="${path}" class="text-subtle hover:text-accent">${label}</a>`).join('')}`
  + `</nav><p class="text-subtle">© ${BRAND}</p></div></footer>`;

/** GA4 conta da sé solo i video YouTube incorporati: avvio e fine del player vanno inviati a mano. */
const PLAY_EVENTS = `<script>(function(){var v=document.querySelector('.vp video');if(!v)return;var d=window.dataLayer=window.dataLayer||[];function g(){d.push(arguments)}var sent={};function send(n){if(sent[n])return;sent[n]=1;g('event',n,{video_title:document.querySelector('.vp h1').textContent,video_url:location.href,video_provider:'site'})}v.addEventListener('play',function(){send('video_start')});v.addEventListener('ended',function(){send('video_complete')})})()</script>`;

const STYLE = `<style>
.vp-bar{display:flex;flex-wrap:wrap;align-items:center;gap:.25rem 1rem;max-width:80rem;margin:0 auto;padding:.5rem 1rem}
.vp-tabs{display:flex;flex-wrap:wrap;flex:1 1 100%;min-width:0;gap:0 .25rem}
.vp-tabs a{display:flex;align-items:center;min-height:44px;padding:0 .5rem}
.vp-foot{max-width:54rem;margin:0 auto;padding:1.5rem 1rem 6rem;font-size:.875rem}
.vp-foot nav{display:flex;flex-wrap:wrap;gap:0 1.25rem}
.vp-foot nav a{display:inline-flex;align-items:center;min-height:44px}
@media (min-width:768px){.vp-head{position:sticky;top:0;z-index:50}.vp-tabs{flex:1 1 auto;justify-content:flex-end}.vp-foot{padding-bottom:2rem}}
.vp{max-width:64rem;margin:0 auto;padding:1rem 1rem 3rem;color:var(--color-body);font-family:'Inter',ui-sans-serif,system-ui,-apple-system,sans-serif}
.vp ::selection{background:var(--color-accent);color:#fff}
.vp a{color:var(--color-link);text-underline-offset:.18em}
.vp a:focus-visible,.vp video:focus-visible{outline:2px solid var(--color-accent);outline-offset:2px}
.vp-crumbs{display:flex;gap:.5rem;flex-wrap:wrap;font-size:.875rem;color:var(--color-subtle);margin-bottom:1rem}
.vp h1{font-family:'Space Grotesk',ui-sans-serif,system-ui,sans-serif;color:var(--color-heading);font-size:1.75rem;line-height:1.2;letter-spacing:-.02em;text-wrap:balance;margin:0 0 .5rem}
.vp h2{font-family:'Space Grotesk',ui-sans-serif,system-ui,sans-serif;color:var(--color-heading);font-size:1.25rem;line-height:1.3;margin:2rem 0 .75rem}
.vp-meta{font-size:.875rem;color:var(--color-subtle);font-variant-numeric:tabular-nums;margin:0 0 1rem}
.vp-player{margin:0 auto;width:min(100%,calc(72vh * 9 / 16))}
.vp-player video{display:block;width:100%;height:auto;aspect-ratio:9/16;background:var(--color-surface-alt);border:1px solid var(--color-edge);border-radius:16px}
.vp-player figcaption{font-size:.8125rem;line-height:1.45;color:var(--color-subtle);margin-top:.5rem}
.vp-lede{font-size:1.125rem;line-height:1.6;color:var(--color-strong);margin:1.5rem 0 0;max-width:65ch}
.vp-script{max-width:65ch;line-height:1.7}
.vp-script h3{font-size:1rem;font-weight:600;color:var(--color-strong);margin:1.25rem 0 .25rem}
.vp-script p{margin:0 0 .75rem}
.vp-source{margin:2rem 0 0;padding:1rem 1.25rem;background:var(--color-surface-alt);border:1px solid var(--color-edge);border-radius:12px;max-width:65ch}
.vp-source a{display:inline-block;min-height:44px;padding:.625rem 0;font-weight:600}
.vp-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1.5rem 1rem;margin:1.5rem 0 0;padding:0;list-style:none}
.vp-grid a{display:block;color:var(--color-heading);text-decoration:none}
.vp-grid a:hover .vp-title{text-decoration:underline}
.vp-grid img{display:block;width:100%;height:auto;aspect-ratio:9/16;object-fit:cover;border:1px solid var(--color-edge);border-radius:12px;background:var(--color-surface-alt)}
.vp-title{display:block;margin-top:.5rem;font-weight:600;line-height:1.35}
.vp-date{display:block;font-size:.8125rem;color:var(--color-subtle);font-variant-numeric:tabular-nums}
@media (min-width:768px){
.vp h1{font-size:2.25rem}
.vp-grid{grid-template-columns:repeat(4,minmax(0,1fr))}
.vp-watch{display:grid;grid-template-columns:minmax(0,22rem) minmax(0,1fr);gap:2.5rem;align-items:start}
.vp-player{position:sticky;top:5.5rem;width:100%}
.vp-lede{margin-top:0}
}
</style>`;

/** Il testo nasce per la voce («148200 franchi», «5.3 per cento»): in pagina i numeri vanno scritti per chi legge. */
export const readableNumbers = (text: string): string => text
  .replace(/(\d)\.(\d{1,2})(?=\s*(?:%|per cento))/g, '$1,$2')
  // Solo importi e conteggi: un CAP o un numero di telefono restano come sono.
  .replace(/(?<![\d.,'’])[1-9]\d{4,}(?=\s*(?:euro|franchi|CHF|EUR|€|persone|frontalieri|posti|abitanti))|(?<=(?:CHF|EUR|€)\s?)[1-9]\d{4,}/g,
    (digits) => digits.replace(/\B(?=(\d{3})+$)/g, '.'));

/**
 * Sotto i 120 caratteri la cornice aggiunge una frase generica uguale per tutto il sito: la coda detta qui che
 * cosa c'è nella pagina, nella misura più lunga che sta nei 150.
 */
export function watchDescription(video: Pick<VideoPageEntry, 'description' | 'durationMs'>): string {
  const base = video.description.trim();
  if (base.length >= 120) return base;
  const tails = [
    ` Guarda il video di ${seconds(video.durationMs)} secondi con il testo completo e la fonte, per chi lavora tra Italia e Svizzera.`,
    ` Guarda il video di ${seconds(video.durationMs)} secondi con il testo completo e la fonte.`,
    ` Video di ${seconds(video.durationMs)} secondi con testo completo e fonte.`,
    ' Video con testo e fonte.',
  ];
  return base + (tails.find((tail) => base.length + tail.length <= 150) ?? '');
}

function cardsHtml(videos: readonly VideoPageEntry[], eagerFirst: number): string {
  return `<ul class="vp-grid">${videos.map((video, index) => `<li><a href="${videoPagePath(video.slug)}">`
    + `<img src="${escapeHtml(video.posterUrl)}" alt="" width="${video.width}" height="${video.height}"${index < eagerFirst ? '' : ' loading="lazy"'} />`
    + `<span class="vp-title">${escapeHtml(video.title)}</span>`
    + `<span class="vp-date">${shortDay(video.publishedAt)} · ${seconds(video.durationMs)} s</span></a></li>`).join('')}</ul>`;
}

const PUBLISHER_LD = {
  '@type': 'Organization',
  name: BRAND,
  url: `${VIDEO_SITE_ORIGIN}/`,
  logo: { '@type': 'ImageObject', url: `${VIDEO_SITE_ORIGIN}/icons/icon-512x512.png`, width: 512, height: 512 },
};

/** Senza `distDir` la cornice non mette né l'app né il suo foglio di stile: il secondo si aggiunge qui. */
const SITE_CSS = asyncCssLink('/assets/index.css');

/** La barra va prima del contenuto e il piè di pagina dopo: la cornice condivisa non ha un punto per metterli. */
const withChrome = (html: string): string => html
  .replace(/<body[^>]*>/, (body) => `${body}${HEADER_HTML}`)
  .replace('</body>', () => `${FOOTER_HTML}</body>`);

const breadcrumbLd = (items: readonly (readonly [string, string])[]): string => JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, path], index) => ({
    '@type': 'ListItem', position: index + 1, name, item: `${VIDEO_SITE_ORIGIN}${path}`,
  })),
});

export function videoObjectLd(video: VideoPageEntry): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: video.title,
    description: video.description,
    thumbnailUrl: [video.posterUrl],
    uploadDate: video.publishedAt,
    duration: isoDuration(video.durationMs),
    contentUrl: video.videoUrl,
    width: video.width,
    height: video.height,
    url: `${VIDEO_SITE_ORIGIN}${videoPagePath(video.slug)}`,
    mainEntityOfPage: `${VIDEO_SITE_ORIGIN}${videoPagePath(video.slug)}`,
    publisher: PUBLISHER_LD,
    inLanguage: 'it',
    transcript: video.sections.map((section) => readableNumbers(section.text)).join(' '),
    isBasedOn: video.sourceUrl,
  });
}

export function renderVideoWatchPage(
  video: VideoPageEntry,
  { related = [] }: { readonly related?: readonly VideoPageEntry[] } = {},
): string {
  const path = videoPagePath(video.slug);
  const description = watchDescription(video);
  const bodyHtml = `${STYLE}<article class="vp">
<nav class="vp-crumbs" aria-label="Percorso"><a href="/">Home</a><span aria-hidden="true">/</span><a href="${VIDEO_INDEX_PATH}">Video</a><span aria-hidden="true">/</span><span aria-current="page">${escapeHtml(video.title)}</span></nav>
<h1>${escapeHtml(video.title)}</h1>
<p class="vp-meta"><time datetime="${escapeHtml(video.publishedAt)}">${dayLabel(video.publishedAt)}</time> · ${seconds(video.durationMs)} secondi</p>
<div class="vp-watch">
<figure class="vp-player">
<video controls playsinline preload="metadata" poster="${escapeHtml(video.posterUrl)}" width="${video.width}" height="${video.height}" src="${escapeHtml(video.videoUrl)}"></video>
<figcaption>${AI_NOTE}</figcaption>
</figure>
<div>
<p class="vp-lede">${escapeHtml(video.description)}</p>
<div class="vp-script"><h2>Il testo del video</h2>
${video.sections.map((section) => `${section.heading ? `<h3>${escapeHtml(section.heading)}</h3>` : ''}<p>${escapeHtml(readableNumbers(section.text))}</p>`).join('\n')}
</div>
<p class="vp-source">Fonte e approfondimento:<br /><a href="${escapeHtml(video.sourceUrl)}">${escapeHtml(video.sourceLabel)}</a></p>
</div>
</div>
${related.length ? `<h2>Altri video</h2>${cardsHtml(related.slice(0, 4), 0)}` : ''}
</article>${PLAY_EVENTS}`;
  const extraHeadHtml = [
    SITE_CSS,
    `<meta property="og:video" content="${escapeHtml(video.videoUrl)}">`,
    `<meta property="og:video:secure_url" content="${escapeHtml(video.videoUrl)}">`,
    '<meta property="og:video:type" content="video/mp4">',
    `<meta property="og:video:width" content="${video.width}">`,
    `<meta property="og:video:height" content="${video.height}">`,
  ].join('\n');
  return withChrome(buildSeoPageHtml({
    locale: 'it',
    title: `Video: ${video.title}`,
    description,
    canonicalUrl: `${VIDEO_SITE_ORIGIN}${path}`,
    bodyHtml,
    jsonLdScripts: [breadcrumbLd([['Home', '/'], ['Video', VIDEO_INDEX_PATH], [video.title, path]]), videoObjectLd(video)],
    ogImage: video.socialImageUrl ?? video.posterUrl,
    ogImageType: 'image/jpeg',
    ogImageWidth: video.socialImageUrl ? 1200 : video.width,
    ogImageHeight: video.socialImageUrl ? 630 : video.height,
    ogImageAlt: video.title,
    ogType: 'video.other',
    robots: 'index,follow,max-video-preview:-1,max-image-preview:large',
    extraHeadHtml,
  }));
}

export function renderVideoIndexPage(videos: readonly VideoPageEntry[]): string {
  const bodyHtml = `${STYLE}<div class="vp">
<nav class="vp-crumbs" aria-label="Percorso"><a href="/">Home</a><span aria-hidden="true">/</span><span aria-current="page">Video</span></nav>
<h1>${INDEX_TITLE}</h1>
<p class="vp-meta">${INDEX_LEDE}</p>
${cardsHtml(videos, 2)}
</div>`;
  const itemList = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: INDEX_TITLE,
    itemListElement: videos.map((video, index) => ({
      '@type': 'ListItem', position: index + 1, name: video.title, url: `${VIDEO_SITE_ORIGIN}${videoPagePath(video.slug)}`,
    })),
  });
  const newest = videos[0];
  return withChrome(buildSeoPageHtml({
    locale: 'it',
    title: INDEX_TITLE,
    description: INDEX_DESCRIPTION,
    canonicalUrl: `${VIDEO_SITE_ORIGIN}${VIDEO_INDEX_PATH}`,
    bodyHtml,
    jsonLdScripts: [breadcrumbLd([['Home', '/'], ['Video', VIDEO_INDEX_PATH]]), itemList],
    ogImage: newest?.socialImageUrl ?? newest?.posterUrl,
    ogImageType: 'image/jpeg',
    ogImageWidth: newest?.socialImageUrl ? 1200 : newest?.width,
    ogImageHeight: newest?.socialImageUrl ? 630 : newest?.height,
    extraHeadHtml: SITE_CSS,
  }));
}
