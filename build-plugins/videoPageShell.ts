/**
 * Pagine della sezione video (`/video/` e `/video/<slug>/`), rese fuori dalla build da
 * `scripts/publish-video-pages.mjs` e servite dal Worker.
 *
 * Il layout sta in uno <style> della pagina e usa le variabili colore del sito: una classe Tailwind nuova
 * esisterebbe nel CSS solo dopo un deploy completo, e la sezione deve poter cambiare senza.
 * Le parole chiave per Google sono nel testo vero: titolo, riassunto e la trascrizione scena per scena.
 */
import { buildSeoPageHtml } from './shared/seoPageShell';

export const VIDEO_SITE_ORIGIN = 'https://frontaliereticino.ch';
export const VIDEO_INDEX_PATH = '/video/';
const INDEX_TITLE = 'Video per frontalieri in Ticino';
const INDEX_LEDE = 'Fisco, permessi e dogane spiegati in meno di un minuto, con il testo e le fonti.';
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

const seconds = (ms: number): number => Math.max(1, Math.round(ms / 1000));

const isoDuration = (ms: number): string => {
  const total = seconds(ms);
  return `PT${total >= 60 ? `${Math.floor(total / 60)}M` : ''}${total % 60}S`;
};

const STYLE = `<style>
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

function cardsHtml(videos: readonly VideoPageEntry[], eagerFirst: number): string {
  return `<ul class="vp-grid">${videos.map((video, index) => `<li><a href="${videoPagePath(video.slug)}">`
    + `<img src="${escapeHtml(video.posterUrl)}" alt="" width="${video.width}" height="${video.height}"${index < eagerFirst ? '' : ' loading="lazy"'} />`
    + `<span class="vp-title">${escapeHtml(video.title)}</span>`
    + `<span class="vp-date">${dayLabel(video.publishedAt)} · ${seconds(video.durationMs)} secondi</span></a></li>`).join('')}</ul>`;
}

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
    inLanguage: 'it',
    transcript: video.sections.map((section) => section.text).join(' '),
    isBasedOn: video.sourceUrl,
  });
}

export function renderVideoWatchPage(
  video: VideoPageEntry,
  { related = [], distDir }: { readonly related?: readonly VideoPageEntry[]; readonly distDir?: string } = {},
): string {
  const path = videoPagePath(video.slug);
  const bodyHtml = `${STYLE}<article class="vp">
<nav class="vp-crumbs" aria-label="Percorso"><a href="/">Home</a><span aria-hidden="true">/</span><a href="${VIDEO_INDEX_PATH}">Video</a></nav>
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
${video.sections.map((section) => `${section.heading ? `<h3>${escapeHtml(section.heading)}</h3>` : ''}<p>${escapeHtml(section.text)}</p>`).join('\n')}
</div>
<p class="vp-source">Fonte e approfondimento:<br /><a href="${escapeHtml(video.sourceUrl)}">${escapeHtml(video.sourceLabel)}</a></p>
</div>
</div>
${related.length ? `<h2>Altri video</h2>${cardsHtml(related.slice(0, 4), 0)}` : ''}
</article>`;
  return buildSeoPageHtml({
    locale: 'it',
    title: video.title,
    description: video.description,
    canonicalUrl: `${VIDEO_SITE_ORIGIN}${path}`,
    bodyHtml,
    jsonLdScripts: [breadcrumbLd([['Home', '/'], ['Video', VIDEO_INDEX_PATH], [video.title, path]]), videoObjectLd(video)],
    ogImage: video.posterUrl,
    ogImageType: 'image/jpeg',
    ogImageWidth: video.width,
    ogImageHeight: video.height,
    ogImageAlt: video.title,
    ogType: 'video.other',
    robots: 'index,follow,max-video-preview:-1,max-image-preview:large',
    distDir,
  });
}

export function renderVideoIndexPage(
  videos: readonly VideoPageEntry[],
  { distDir }: { readonly distDir?: string } = {},
): string {
  const bodyHtml = `${STYLE}<div class="vp">
<nav class="vp-crumbs" aria-label="Percorso"><a href="/">Home</a></nav>
<h1>${INDEX_TITLE}</h1>
<p class="vp-meta">${INDEX_LEDE}</p>
${cardsHtml(videos, 2)}
</div>`;
  return buildSeoPageHtml({
    locale: 'it',
    title: INDEX_TITLE,
    description: INDEX_LEDE,
    canonicalUrl: `${VIDEO_SITE_ORIGIN}${VIDEO_INDEX_PATH}`,
    bodyHtml,
    jsonLdScripts: [breadcrumbLd([['Home', '/'], ['Video', VIDEO_INDEX_PATH]])],
    ogImage: videos[0]?.posterUrl,
    ogImageType: 'image/jpeg',
    ogImageWidth: videos[0]?.width,
    ogImageHeight: videos[0]?.height,
    distDir,
  });
}
