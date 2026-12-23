import path from 'path';
// Statico, NON `await import('node:fs')` dentro closeBundle (#5001): quell'await
// sospendeva il plugin prima del loop che registra le hero card, e
// `seoHeroCardsPlugin` drenava il registry nello stesso tick — le 4 pagine
// guides finivano con un <img> verso un webp mai generato.
import fs from 'node:fs';
import { clampMetaDescription } from './shared/titleSuffix';
import {
  renderSeoHeroImage,
  seoHeroImageObject,
  seoHeroImageUrl,
  SEO_HERO_WIDTH,
  SEO_HERO_HEIGHT,
  type SeoHeroImageOpts,
} from './shared/seoHeroImage';
import { createHash } from 'node:crypto';
import type { Plugin } from 'vite';
import { BASE_URL, ANALYTICS_SNIPPET, ROBOTS_INDEX_ENHANCED_CONTENT } from './constants';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { formatUpdatedDate } from './shared/humanDate';
import { PDF_PAGE_A4, PDF_MARGIN_DEFAULT, PDF_BASE_PALETTE, collectPdfBuffer } from './shared/pdfKitTheme';
import {
  assertDistFilePathAvailable,
  assertNoFileDirectoryPathCollisions,
} from './sharedWriteRegistry';
import { decodeControlEscapesByField } from '../scripts/lib/unescape-ts-string.mjs';

/**
 * Cache directory for the PDF content-hash manifest. Mirrors the convention
 * used by `contentHash.ts`. The manifest stores `filename → sha256(source)`
 * so the plugin can skip regeneration when neither the source markdown nor
 * the rendering options have changed since the previous build.
 *
 * Contents survive across CI runs via the `actions/cache@v6` step keyed on
 * the plugin source + the article body files.
 */
const PDF_CACHE_DIR = '.build-cache';
const PDF_MANIFEST_FILE = 'pdf-manifest.json';

interface PdfManifest {
 readonly version: number;
 readonly hashes: Readonly<Record<string, string>>;
}

interface PdfCacheEntry {
 /** Absolute path to the cached PDF (under the cache dir). */
 readonly cachedPath: string;
 /** Source content hash that produced the cached PDF. */
 readonly hash: string;
}

interface PdfGuide {
 filename: string;
 title: string;
 subtitle: string;
 /** BlogArticleId used to locate the blog body file under services/locales/blog-body/it/{articleSlug}.ts */
 articleSlug: string;
 /** Canonical IT URL slug under /articoli-frontaliere/, resolved from BLOG_SLUGS in routerBlogData.ts */
 articleUrlSlug: string;
 bodyText: string;
 /** Month shown on the cover: when the text of this guide was last revised. */
 coverDate: string;
}

const GUIDES: PdfGuide[] = [
 {
 filename: 'guida-completa-frontaliere-2026',
 title: 'Guida Completa Frontaliere 2026',
 subtitle: 'Tutto ciò che devi sapere per lavorare in Svizzera dal confine italiano',
 articleSlug: 'guida-completa-frontaliere',
 articleUrlSlug: 'guida-completa-diventare-frontaliere-svizzera',
 bodyText: 'La guida per frontalieri copre le regole del 2026: accordo fiscale Italia-Svizzera, scelta tra permesso G e permesso B, ricerca del lavoro e contratto, contributi AVS e LPP, assicurazione sanitaria, dichiarazione dei redditi e scadenze.',
 coverDate: 'Dicembre 2026',
 },
 {
 filename: 'permesso-g-vantaggi-svantaggi',
 title: 'Permesso G: Vantaggi e Svantaggi',
 subtitle: 'Analisi completa del permesso per frontalieri nel 2026',
 articleSlug: 'permesso-g-vantaggi-svantaggi',
 articleUrlSlug: 'permesso-g-vantaggi-svantaggi-frontaliere',
 bodyText: 'Il permesso G autorizza i cittadini UE/AELS che abitano fuori dalla Svizzera a lavorarvi. La guida ne analizza vantaggi e svantaggi: imposte di vecchi e nuovi frontalieri secondo l\'Accordo del 2020, contributi svizzeri, disoccupazione, assicurazione sanitaria, pendolarismo e cambio, con il confronto con il permesso B.',
 coverDate: 'Dicembre 2026',
 },
 {
 filename: 'lamal-vs-ssn-frontalieri',
 title: 'LAMal vs SSN per Frontalieri',
 subtitle: 'Guida alla scelta dell\'assicurazione sanitaria',
 articleSlug: 'lamal-vs-ssn-decisione',
 articleUrlSlug: 'lamal-vs-ssn-guida-scelta-frontaliere',
 bodyText: 'Chi abita in Italia e lavora in Svizzera sceglie tra LAMal e Servizio sanitario italiano entro tre mesi dall\'inizio del lavoro. La guida confronta i premi 2026 per chi risiede in Italia, la franchigia di 300 franchi, la copertura, i familiari e il contributo sanitario, con scenari pratici.',
 coverDate: 'Dicembre 2026',
 },
 {
 filename: 'trovare-lavoro-ticino-frontaliere',
 title: 'Trovare Lavoro in Ticino',
 subtitle: 'Strategie efficaci per frontalieri nel mercato svizzero',
 articleSlug: 'trovare-lavoro-ticino',
 articleUrlSlug: 'trovare-lavoro-ticino-guida-frontaliere',
 bodyText: 'Il mercato del lavoro ticinese offre opportunità in settori come farmaceutica, finanza, logistica e IT, con salari mediamente superiori a quelli italiani. Questa guida presenta le strategie più efficaci per trovare lavoro come frontaliere: dai portali specializzati (jobs.ch, jobscout24) alle agenzie interinali, dalla candidatura spontanea alle aziende del Luganese fino al networking professionale. Include consigli su CV svizzero, colloquio di lavoro e aspettative salariali per ruolo.',
 coverDate: 'Aprile 2026',
 },
];

/* ── Colour palette (hex strings for pdfkit) ─────────────── */
const COLORS = {
 ...PDF_BASE_PALETTE,
 link: '#2563eb', // blue-600
 bullet: '#1e40af', // blue-800
};

const PAGE = PDF_PAGE_A4;
const MARGIN = PDF_MARGIN_DEFAULT;
const CONTENT_WIDTH = PAGE.width - MARGIN.left - MARGIN.right;

/* ── Parsed content types ─────────────────────────────────── */
interface Section { type: 'h2' | 'h3'; text: string }
interface ContentBlock {
 type: 'h2' | 'h3' | 'paragraph' | 'bullet';
 text: string;
}

/**
 * Read a blog body .ts file and extract the markdown content strings.
 * Returns concatenated body1+body2+... in order.
 * Handles both single-quoted ('...') and backtick-quoted (`...`) values.
 */
function extractArticleContent(
 fs: typeof import('node:fs'),
 rootDir: string,
 articleSlug: string,
): string | null {
 const filePath = path.join(rootDir, 'services', 'locales', 'blog-body', 'it', `${articleSlug}.ts`);

 if (!fs.existsSync(filePath)) return null;

 const raw = fs.readFileSync(filePath, 'utf-8');
 const bodies: string[] = [];

 for (let n = 1; n <= 20; n++) {
 const keyStr = `'blog.article.${articleSlug}.body${n}':`;
 const idx = raw.indexOf(keyStr);
 if (idx < 0) break;

 // Find the opening delimiter (single-quote or backtick) after the colon
 let pos = idx + keyStr.length;
 while (pos < raw.length && raw[pos] !== "'" && raw[pos] !== '`') pos++;
 if (pos >= raw.length) break;

 const delimiter = raw[pos]; // either "'" or "`"
 const start = pos + 1;
 pos = start;

 if (delimiter === '`') {
 // Backtick: scan for unescaped closing backtick
 while (pos < raw.length) {
 if (raw[pos] === '`' && raw[pos - 1] !== '\\') break;
 pos++;
 }
 } else {
 // Single quote: scan for unescaped closing quote
 while (pos < raw.length) {
 if (raw[pos] === "'" && raw[pos - 1] !== '\\') break;
 pos++;
 }
 }

 let value = raw.substring(start, pos);

 // Unescape depending on delimiter style
 if (delimiter === "'") {
 value = decodeControlEscapesByField(value, 'body');
 } else {
 // Template literals use the same control policy; literal line breaks remain
 // untouched because they are not escapes in the captured source.
 value = decodeControlEscapesByField(value, 'template');
 }

 bodies.push(value);
 }

 return bodies.length > 0 ? bodies.join('\n\n') : null;
}

/**
 * The built-in PDF fonts only encode WinAnsi: anything else (emoji, arrows,
 * flags) comes out as garbage, so it is replaced or dropped before rendering.
 */
function toPdfText(text: string): string {
  return text
    .replace(/→/g, '->')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/\u202f/g, ' ')
    .replace(/[^\t\n\r\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** Strip markdown formatting (bold, italic, links) and inline HTML to plain text. */
function stripMarkdownFormatting(text: string): string {
  return toPdfText(text
    .replace(/<\/?[a-z][^>]*>/gi, '') // <a href="…">text</a> keeps the text
    .replace(/\*\*([^*]+)\*\*/g, '$1')   // **bold**
    .replace(/\*([^*]+)\*/g, '$1')       // *italic*
    .replace(/`([^`]+)`/g, '$1')         // `code`
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // [text](url)
    .replace(/~~([^~]+)~~/g, '$1'));     // ~~strikethrough~~
}

const TABLE_SEPARATOR = /^\|[\s:|-]+\|?$/;

function tableCells(row: string): string[] {
  return row.replace(/^\||\|$/g, '').split('|').map((cell) => stripMarkdownFormatting(cell.trim()));
}

/** One table row as a sentence-like bullet, each value named after its column. */
function tableRowText(header: string[], cells: string[]): string {
  const [label, ...values] = cells;
  if (header.length <= 2) return `${label}: ${values.join(' ')}`;
  return `${label} — ${values.map((value, i) => `${header[i + 1]}: ${value}`).join('; ')}`;
}

/** Parse markdown content into structured blocks for PDF rendering. */
export function parsePdfContent(markdown: string): { sections: Section[]; blocks: ContentBlock[] } {
  const sections: Section[] = [];
  const blocks: ContentBlock[] = [];
  const lines = markdown.split('\n');
  let tableHeader: string[] | null = null;

  for (let index = 0; index < lines.length; index++) {
    const trimmed = lines[index].trim();
    if (!trimmed.startsWith('|')) tableHeader = null;
    if (!trimmed || /^-{3,}$/.test(trimmed)) continue;

    if (trimmed.startsWith('|')) {
      if (TABLE_SEPARATOR.test(trimmed)) continue;
      if (TABLE_SEPARATOR.test((lines[index + 1] ?? '').trim())) {
        tableHeader = tableCells(trimmed);
        continue;
      }
      const cells = tableCells(trimmed);
      blocks.push({ type: 'bullet', text: tableRowText(tableHeader ?? cells.slice(0, 2), cells) });
    } else if (trimmed.startsWith('## ')) {
      const text = stripMarkdownFormatting(trimmed.slice(3).trim());
      if (text) {
        sections.push({ type: 'h2', text });
        blocks.push({ type: 'h2', text });
      }
    } else if (trimmed.startsWith('### ')) {
      const text = stripMarkdownFormatting(trimmed.slice(4).trim());
      if (text) {
        sections.push({ type: 'h3', text });
        blocks.push({ type: 'h3', text });
      }
    } else if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      const text = stripMarkdownFormatting(trimmed.slice(2).trim());
      if (text) blocks.push({ type: 'bullet', text });
    } else if (trimmed.startsWith('>') || trimmed.startsWith('#')) {
      // Skip H1/H4+; keep blockquotes as quoted paragraphs.
      if (trimmed.startsWith('> ')) {
        const text = stripMarkdownFormatting(trimmed.slice(2).trim());
        if (text) blocks.push({ type: 'paragraph', text: `« ${text} »` });
      }
    } else {
      const text = stripMarkdownFormatting(trimmed);
      if (text && text.length > 2) blocks.push({ type: 'paragraph', text });
    }
  }

  return { sections, blocks };
}

/**
 * Generate a single PDF whitepaper and return it as a Buffer.
 */
async function generatePdf(guide: PdfGuide, markdown: string): Promise<Buffer> {
 const PDFDocument = (await import('pdfkit')).default;

 const doc = new PDFDocument({
 size: 'A4',
 margins: { top: MARGIN.top, bottom: MARGIN.bottom, left: MARGIN.left, right: MARGIN.right },
 bufferPages: true,
 info: {
 Title: guide.title,
 Author: 'Frontaliere Ticino',
 Subject: guide.subtitle,
 Creator: 'frontaliereticino.ch',
 },
 });
 const bufferPromise = collectPdfBuffer(doc);

 const { sections, blocks } = parsePdfContent(markdown);

 // ── Cover Page ──────────────────────────────────────────
 renderCoverPage(doc, guide);

 // ── Table of Contents ───────────────────────────────────
 if (sections.length > 0) {
 doc.addPage();
 renderTableOfContents(doc, sections);
 }

 // ── Body Content ────────────────────────────────────────
 doc.addPage();
 renderBodyContent(doc, blocks);

 // ── Back Page (CTA) ─────────────────────────────────────
 doc.addPage();
 renderBackPage(doc);

 // ── Page Numbers (footer on every page except cover) ────
 const totalPages = doc.bufferedPageRange().count;
 for (let i = 1; i < totalPages; i++) {
 doc.switchToPage(i);
 // Text below the bottom margin would open a new, blank page: lift it here.
 const { bottom } = doc.page.margins;
 doc.page.margins.bottom = 0;
 const footerY = PAGE.height - 36;
 doc.fontSize(8).fillColor(COLORS.muted);
 doc.text(
 `© 2026 Frontaliere Ticino — frontaliereticino.ch`,
 MARGIN.left, footerY,
 { width: CONTENT_WIDTH / 2, align: 'left' },
 );
 doc.text(
 `Pagina ${i} di ${totalPages - 1}`,
 PAGE.width / 2, footerY,
 { width: CONTENT_WIDTH / 2, align: 'right' },
 );
 doc.page.margins.bottom = bottom;
 }

 doc.end();
 return bufferPromise;
}

function renderCoverPage(doc: PDFKit.PDFDocument, guide: PdfGuide): void {
 // Full-width header background
 doc.rect(0, 0, PAGE.width, PAGE.height).fill(COLORS.headerBg);

 // Title
 doc.fillColor(COLORS.white);
 doc.fontSize(36).font('Helvetica-Bold');
 doc.text(guide.title, MARGIN.left, PAGE.height * 0.3, {
 width: CONTENT_WIDTH,
 align: 'center',
 });

 // Subtitle
 doc.moveDown(0.8);
 doc.fontSize(16).font('Helvetica');
 doc.text(guide.subtitle, MARGIN.left, doc.y, {
 width: CONTENT_WIDTH,
 align: 'center',
 });

 // Branding line
 doc.moveDown(3);
 doc.fontSize(14).font('Helvetica-Bold');
 doc.text('frontaliereticino.ch', MARGIN.left, doc.y, {
 width: CONTENT_WIDTH,
 align: 'center',
 });

 // Date
 doc.moveDown(1);
 doc.fontSize(12).font('Helvetica');
 doc.text(guide.coverDate, MARGIN.left, doc.y, {
 width: CONTENT_WIDTH,
 align: 'center',
 });
}

function renderTableOfContents(doc: PDFKit.PDFDocument, sections: Section[]): void {
 doc.fillColor(COLORS.heading).fontSize(24).font('Helvetica-Bold');
 doc.text('Indice', MARGIN.left, MARGIN.top, { width: CONTENT_WIDTH });
 doc.moveDown(1);

 // Horizontal rule
 doc.strokeColor(COLORS.rule).lineWidth(1);
 doc.moveTo(MARGIN.left, doc.y).lineTo(PAGE.width - MARGIN.right, doc.y).stroke();
 doc.moveDown(0.8);

 let tocIndex = 0;
 for (const section of sections) {
 if (section.type === 'h2') {
 tocIndex++;
 doc.fillColor(COLORS.body).fontSize(12).font('Helvetica-Bold');
 doc.text(`${tocIndex}. ${section.text}`, MARGIN.left, doc.y, {
 width: CONTENT_WIDTH,
 });
 doc.moveDown(0.3);
 } else if (section.type === 'h3') {
 doc.fillColor(COLORS.muted).fontSize(10).font('Helvetica');
 doc.text(` ${section.text}`, MARGIN.left + 16, doc.y, {
 width: CONTENT_WIDTH - 16,
 });
 doc.moveDown(0.2);
 }

 // If we're near the bottom, stop to avoid overflow (ToC is a preview)
 if (doc.y > PAGE.height - MARGIN.bottom - 40) break;
 }
}

function renderBodyContent(doc: PDFKit.PDFDocument, blocks: ContentBlock[]): void {
 for (const block of blocks) {
 // Check if we need a new page (leave room for at least a heading + paragraph)
 const spaceNeeded = block.type === 'h2' ? 60 : block.type === 'h3' ? 45 : 30;
 if (doc.y > PAGE.height - MARGIN.bottom - spaceNeeded) {
 doc.addPage();
 }

 switch (block.type) {
 case 'h2':
 doc.moveDown(0.8);
 // Horizontal rule before H2
 doc.strokeColor(COLORS.rule).lineWidth(0.5);
 doc.moveTo(MARGIN.left, doc.y).lineTo(PAGE.width - MARGIN.right, doc.y).stroke();
 doc.moveDown(0.5);
 doc.fillColor(COLORS.heading).fontSize(18).font('Helvetica-Bold');
 doc.text(block.text, MARGIN.left, doc.y, { width: CONTENT_WIDTH });
 doc.moveDown(0.4);
 break;

 case 'h3':
 doc.moveDown(0.5);
 doc.fillColor(COLORS.heading).fontSize(14).font('Helvetica-Bold');
 doc.text(block.text, MARGIN.left, doc.y, { width: CONTENT_WIDTH });
 doc.moveDown(0.3);
 break;

 case 'bullet':
 doc.fillColor(COLORS.bullet).fontSize(10).font('Helvetica-Bold');
 doc.text('•', MARGIN.left, doc.y, { continued: false });
 doc.fillColor(COLORS.body).fontSize(10).font('Helvetica');
 doc.text(block.text, MARGIN.left + 14, doc.y - 12, {
 width: CONTENT_WIDTH - 14,
 });
 doc.moveDown(0.15);
 break;

 case 'paragraph':
 doc.fillColor(COLORS.body).fontSize(10).font('Helvetica');
 doc.text(block.text, MARGIN.left, doc.y, {
 width: CONTENT_WIDTH,
 lineGap: 3,
 });
 doc.moveDown(0.4);
 break;
 }
 }
}

function renderBackPage(doc: PDFKit.PDFDocument): void {
 // Centered CTA page
 doc.rect(0, 0, PAGE.width, PAGE.height).fill(COLORS.headerBg);

 doc.fillColor(COLORS.white);
 doc.fontSize(22).font('Helvetica-Bold');
 doc.text('Calcola il tuo stipendio netto', MARGIN.left, PAGE.height * 0.35, {
 width: CONTENT_WIDTH,
 align: 'center',
 });

 doc.moveDown(1);
 doc.fontSize(14).font('Helvetica');
 doc.text(
 'Usa il simulatore gratuito per confrontare stipendio netto, tasse e contributi tra Svizzera e Italia.',
 MARGIN.left, doc.y,
 { width: CONTENT_WIDTH, align: 'center' },
 );

 doc.moveDown(2);
 doc.fillColor(COLORS.link).fontSize(16).font('Helvetica-Bold');
 doc.text('frontaliereticino.ch/calcola-stipendio', MARGIN.left, doc.y, {
 width: CONTENT_WIDTH,
 align: 'center',
 link: `${BASE_URL}/calcola-stipendio/`,
 });

 doc.moveDown(4);
 doc.fillColor(COLORS.muted).fontSize(10).font('Helvetica');
 doc.text(
 '© 2026 Frontaliere Ticino — Tutti i diritti riservati',
 MARGIN.left, doc.y,
 { width: CONTENT_WIDTH, align: 'center' },
 );
}

/* ── HTML Landing Page for each PDF ──────────────────────── */

function generateLandingPage(guide: PdfGuide, pdfSizeKb: string, dateStamp: string): string {
 const canonical = `${BASE_URL}/guides/${guide.filename}/`;
 const pdfUrl = `${BASE_URL}/guides/${guide.filename}.pdf`;
 // Italian-only guide landing page — omit hreflang entirely so
 // audit-hreflang's "any hreflang ⇒ ≥5 entries" invariant doesn't fire.
 // The <html lang="it"> + <link rel="canonical"> below is sufficient
 // for single-locale pages.
 const hreflangLinks = '';
 const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

 // One description of the hero, used three times: the <img>, `DigitalDocument.image`
 // and `og:image`, all deriving their URL from this single (family, key, locale).
 const hero: SeoHeroImageOpts = {
 family: 'guides', key: guide.articleSlug, locale: 'it',
 headline: guide.title, eyebrow: guide.subtitle, alt: guide.title,
 };

 const jsonLd = inlineScriptJson({
 '@context': 'https://schema.org',
 '@type': 'DigitalDocument',
 name: guide.title,
 description: guide.subtitle,
 url: canonical,
 image: seoHeroImageObject(hero),
 encodingFormat: 'application/pdf',
 encoding: { '@type': 'MediaObject', contentUrl: pdfUrl, encodingFormat: 'application/pdf' },
 author: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
 publisher: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
 inLanguage: 'it',
 isAccessibleForFree: true,
 });

 // BreadcrumbList — Home → Guide → this guide (D.2 coverage baseline).
 const breadcrumbLd = inlineScriptJson({
 '@context': 'https://schema.org',
 '@type': 'BreadcrumbList',
 itemListElement: [
 { '@type': 'ListItem', position: 1, name: 'Home', item: `${BASE_URL}/` },
 { '@type': 'ListItem', position: 2, name: 'Guide', item: `${BASE_URL}/guides/` },
 { '@type': 'ListItem', position: 3, name: guide.title, item: canonical },
 ],
 });

 return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(guide.title)} | Frontaliere Ticino</title>
<meta name="description" content="${esc(clampMetaDescription(guide.subtitle, undefined, 'it'))}">
<meta name="robots" content="${ROBOTS_INDEX_ENHANCED_CONTENT}">
<link rel="canonical" href="${canonical}">
${hreflangLinks}
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(guide.title)}">
<meta property="og:description" content="${esc(clampMetaDescription(guide.subtitle, undefined, 'it'))}">
<meta property="og:url" content="${canonical}">
<meta property="og:site_name" content="Frontaliere Ticino">
<!-- Was /icons/icon-512x512.png: a 512x512 square app icon, below the 1200-wide
     minimum a large Discover/Twitter card needs and not about this guide at all. -->
<meta property="og:image" content="${seoHeroImageUrl(hero)}">
<meta property="og:image:width" content="${SEO_HERO_WIDTH}">
<meta property="og:image:height" content="${SEO_HERO_HEIGHT}">
<meta property="og:image:type" content="image/webp">
<meta property="og:image:alt" content="${esc(guide.title)}">
<script type="application/ld+json">${jsonLd}</script>
<script type="application/ld+json">${breadcrumbLd}</script>
${ANALYTICS_SNIPPET}
<style>
body{font-family:system-ui,-apple-system,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;color:#334155;line-height:1.6}
h1{color:#1e293b;font-size:1.75rem;margin-bottom:0.25rem}
.subtitle{color:#64748b;font-size:1.1rem;margin-bottom:2rem}
.download-box{background:#f0f9ff;border:1px solid #bae6fd;border-radius:12px;padding:1.5rem;text-align:center;margin:2rem 0}
.download-btn{display:inline-block;background:#2563eb;color:#fff;padding:0.75rem 2rem;border-radius:8px;text-decoration:none;font-weight:600;font-size:1.1rem}
.download-btn:hover{background:#1d4ed8}
.meta{color:#64748b;font-size:0.9rem;margin-top:0.5rem}
nav{margin-top:2rem;padding-top:1rem;border-top:1px solid #e2e8f0;font-size:0.9rem;color:#64748b}
nav a{color:#2563eb;text-decoration:none}
</style>
</head>
<body>
<article>
<h1>${esc(guide.title)}</h1>
<p class="subtitle">${esc(guide.subtitle)}</p>
${renderSeoHeroImage(hero)}
<div class="download-box">
<a class="download-btn" href="${pdfUrl}" download>📥 Scarica PDF (${pdfSizeKb} KB)</a>
<p class="meta">Formato PDF · Gratuito · Data di revisione del documento non documentata<br>Pagina generata: ${esc(formatUpdatedDate(dateStamp, 'it'))}</p>
</div>
<p>${esc(guide.bodyText)}</p>
<p>Questa guida fa parte delle risorse gratuite di <a href="/">Frontaliere Ticino</a> per i lavoratori transfrontalieri tra Svizzera e Italia.</p>
<p>Consulta anche l'<a href="/articoli-frontaliere/${guide.articleUrlSlug}/">articolo completo online</a> per consultare il contenuto sul sito.</p>
</article>
<nav>
<a href="/">Simulatore Fiscale</a> · <a href="/guida-frontaliere/">Guida Frontaliere</a> · <a href="/articoli-frontaliere/">Articoli</a> · <a href="/cerca-lavoro-ticino/">Lavoro Ticino</a>
</nav>
</body>
</html>`;
}

/* ── Sitemap update ─────────────────────────────────────── */

function updateGuidesSitemap(fs: typeof import('node:fs'), rootDir: string, generatedGuides: PdfGuide[], dateStamp: string): void {
 const entries = generatedGuides.map(g => {
 const landingUrl = `${BASE_URL}/guides/${g.filename}/`;
 const pdfUrl = `${BASE_URL}/guides/${g.filename}.pdf`;
 return ` <url>
 <loc>${landingUrl}</loc>
 <changefreq>monthly</changefreq>
 <priority>0.7</priority>
 </url>
 <url>
 <loc>${pdfUrl}</loc>
 <changefreq>monthly</changefreq>
 <priority>0.5</priority>
 </url>`;
 }).join('\n');

 const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>
`;
 // Write to both public/ (source) and dist/ (deployed)
 const publicPath = path.join(rootDir, 'public', 'sitemap-guides.xml');
 const distPath = path.join(rootDir, 'dist', 'sitemap-guides.xml');
 fs.writeFileSync(distPath, sitemap, 'utf-8');
 // Also update public/ so the repo stays in sync
 fs.writeFileSync(publicPath, sitemap, 'utf-8');
}

/* ── Cache helpers (perf optimization 2026-04-28) ─────────── */

/**
 * Bump this version when the rendering pipeline changes (fonts, layout,
 * COLORS, page size, footer text, …). Embedded into every cached entry's
 * hash so layout-only changes invalidate the cache cleanly.
 */
const PDF_RENDER_VERSION = 'v2-2026-12-23';

/** Compute a stable hash over the source markdown + render version. */
function hashSource(markdown: string, guide: PdfGuide): string {
 return createHash('sha256')
 .update(PDF_RENDER_VERSION)
 .update('\n')
 .update(guide.filename)
 .update('\n')
 .update(guide.title)
 .update('\n')
 .update(guide.subtitle)
 .update('\n')
 .update(guide.coverDate)
 .update('\n')
 .update(markdown)
 .digest('hex');
}

/** Read the persisted PDF manifest (or return an empty one). */
function loadPdfManifest(
 fs: typeof import('node:fs'),
 rootDir: string,
): PdfManifest {
 try {
 const manifestPath = path.join(rootDir, PDF_CACHE_DIR, PDF_MANIFEST_FILE);
 const raw = fs.readFileSync(manifestPath, 'utf-8');
 const parsed = JSON.parse(raw) as PdfManifest;
 if (parsed && parsed.version === 1 && parsed.hashes && typeof parsed.hashes === 'object') {
 return parsed;
 }
 } catch {
 // Missing or corrupted manifest — start fresh.
 }
 return { version: 1, hashes: {} };
}

/** Persist the PDF manifest. */
function savePdfManifest(
 fs: typeof import('node:fs'),
 rootDir: string,
 manifest: PdfManifest,
): void {
 const cacheDir = path.join(rootDir, PDF_CACHE_DIR);
 fs.mkdirSync(cacheDir, { recursive: true });
 const manifestPath = path.join(cacheDir, PDF_MANIFEST_FILE);
 fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
}

/** Resolve the absolute path of the cached PDF for a guide. */
function getCachedPdfPath(rootDir: string, guide: PdfGuide): string {
 return path.join(rootDir, PDF_CACHE_DIR, 'pdf-cache', `${guide.filename}.pdf`);
}

function assertPdfGuideOutputPaths(rootDir: string): void {
 const outputPaths = GUIDES.flatMap((guide) => [
  path.join(rootDir, 'dist', 'guides', `${guide.filename}.pdf`),
  path.join(rootDir, 'dist', 'guides', guide.filename, 'index.html'),
 ]);
 assertNoFileDirectoryPathCollisions(outputPaths);
 for (const outputPath of outputPaths) assertDistFilePathAvailable(outputPath);
}

/* ── Vite Plugin ──────────────────────────────────────────── */

export function pdfWhitepapersPlugin(rootDir: string): Plugin {
 return {
 name: 'pdf-whitepapers',
 apply: 'build',
 async closeBundle() {
 const outDir = path.join(rootDir, 'dist', 'guides');
 fs.mkdirSync(outDir, { recursive: true });
 // Check output shapes before the per-guide try/catch. A stale file where a
 // landing directory should be, or a future `x.pdf` + `x.pdf/index.html`
 // emission, must fail here rather than be downgraded to a skipped guide and
 // surface much later in a sitemap probe.
 assertPdfGuideOutputPaths(rootDir);

 const startTotal = Date.now();
 const dateStamp = new Date().toISOString().slice(0, 10);
 let generated = 0;
 let skipped = 0;
 const generatedGuides: PdfGuide[] = [];

 // Load the previous manifest and seed the new one. The new manifest
 // is rebuilt from scratch each run so removed guides drop out cleanly.
 const previousManifest = loadPdfManifest(fs, rootDir);
 const nextHashes: Record<string, string> = {};
 const cacheRoot = path.join(rootDir, PDF_CACHE_DIR, 'pdf-cache');
 fs.mkdirSync(cacheRoot, { recursive: true });

 for (const guide of GUIDES) {
 try {
 const markdown = extractArticleContent(fs, rootDir, guide.articleSlug);
 if (!markdown) {
 console.warn(`[pdf-guides] ⚠ Skipped ${guide.filename}: blog body file not found or empty`);
 continue;
 }

 const sourceHash = hashSource(markdown, guide);
 nextHashes[guide.filename] = sourceHash;

 const outPath = path.join(outDir, `${guide.filename}.pdf`);
 const cachedPath = getCachedPdfPath(rootDir, guide);
 const previousHash = previousManifest.hashes[guide.filename];

 // ── Skip path: source unchanged AND cached PDF is on disk ───
 // Copy the cached PDF to dist/ rather than regenerating. The
 // landing page is cheap (HTML string interpolation) so we
 // always re-emit it with page generation time and size, never a new PDF revision date.
 let pdfBuffer: Buffer;
 if (previousHash === sourceHash && fs.existsSync(cachedPath)) {
 pdfBuffer = fs.readFileSync(cachedPath);
 fs.writeFileSync(outPath, pdfBuffer);
 skipped++;
 } else {
 pdfBuffer = await generatePdf(guide, markdown);
 fs.writeFileSync(outPath, pdfBuffer);
 // Persist into the cache directory so subsequent builds can reuse.
 try {
 fs.writeFileSync(cachedPath, pdfBuffer);
 } catch {
 // Cache write is best-effort.
 }
 generated++;
 }

 const sizeKb = (pdfBuffer.length / 1024).toFixed(1);

 // Generate HTML landing page (always — page generation is separate from PDF revision)
 const landingDir = path.join(rootDir, 'dist', 'guides', guide.filename);
 fs.mkdirSync(landingDir, { recursive: true });
 const landingHtml = generateLandingPage(guide, sizeKb, dateStamp);
 fs.writeFileSync(path.join(landingDir, 'index.html'), landingHtml, 'utf-8');

 generatedGuides.push(guide);
 } catch (err) {
 console.warn(`[pdf-guides] ⚠ Failed to generate ${guide.filename}.pdf:`, err);
 }
 }

 // Update sitemap-guides.xml with both landing pages and PDF URLs
 if (generatedGuides.length > 0) {
 updateGuidesSitemap(fs, rootDir, generatedGuides, dateStamp);
 }

 // Persist the manifest (replaces any stale entries from removed guides).
 savePdfManifest(fs, rootDir, { version: 1, hashes: nextHashes });

 const dur = ((Date.now() - startTotal) / 1000).toFixed(2);
 console.log(
 `[pdf-whitepapers] generated ${generated} | skipped ${skipped} | total time ${dur}s (from ${GUIDES.length} guides)`,
 );
 },
 };
}

// Test hook: render the landing without generating a PDF or mutating the cache.
export const __renderPdfLandingPageForTest = generateLandingPage;
