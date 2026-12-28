import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { tables2027Notice } from '../services/fisco/tables2027Notice';
import { BUILD_TARIFF_YEAR } from './shared/buildTariffYear';
import {
  HOMEPAGE_HEADLINE_YEAR,
  HOMEPAGE_SEO_META,
  HOMEPAGE_SEO_TITLES,
  localizeHomepageStaticH1,
  replaceHomepageSeoCopy,
} from './staticPagesPlugin';

type HomepageLocale = 'it' | 'en' | 'de' | 'fr';

function htmlAttribute(tag: string, name: string): string | undefined {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

/** Identify a locale home from its canonical and matching hreflang without rewriting either. */
export function homepageLocaleFromUrlReferences(html: string): HomepageLocale | undefined {
  const links = html.match(/<link\b[^>]*>/gi) ?? [];
  const canonical = links.find((tag) => /^canonical$/i.test(htmlAttribute(tag, 'rel') ?? ''));
  const canonicalHref = canonical && htmlAttribute(canonical, 'href');
  if (!canonicalHref) return undefined;

  let pathname: string;
  try {
    pathname = new URL(canonicalHref, 'https://frontaliereticino.ch').pathname;
  } catch {
    return undefined;
  }
  const locale = ({ '/': 'it', '/en/': 'en', '/de/': 'de', '/fr/': 'fr' } as const)[pathname as '/' | '/en/' | '/de/' | '/fr/'];
  if (!locale) return undefined;
  const alternate = links.find((tag) =>
    /^alternate$/i.test(htmlAttribute(tag, 'rel') ?? '') &&
    (htmlAttribute(tag, 'hreflang') ?? '').toLowerCase() === locale,
  );
  return alternate && htmlAttribute(alternate, 'href') === canonicalHref ? locale : undefined;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function replaceMetaContent(
  html: string,
  attribute: 'name' | 'property',
  key: string,
  replacement: (current: string) => string,
): string {
  const keyPattern = new RegExp(`\\b${attribute}\\s*=\\s*['"]?${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?(?=\\s|/?>|$)`, 'i');
  const contentPattern = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
  return html.replace(/<meta\b[^>]*>/gi, (tag) => {
    if (!keyPattern.test(tag)) return tag;
    const match = tag.match(contentPattern);
    if (!match) return tag;
    const current = match[1] ?? match[2] ?? match[3] ?? '';
    const value = escapeHtml(replacement(current));
    return tag.replace(contentPattern, `content="${value}"`);
  });
}

function removeAgreementYearFromNonScriptHtml(html: string): string {
  const agreement = /\b(Nuovo Accordo Frontalieri|Nuovo Accordo|nuovo accordo fiscale frontalieri|nuovo accordo frontalieri|nuovo accordo) 2026\b/gi;
  return html
    .split(/(<script\b[^>]*>[\s\S]*?<\/script>)/gi)
    .map((part, index) => (index % 2 === 0 ? part.replace(agreement, '$1') : part))
    .join('');
}

function rewriteJsonLdStringField(raw: string, field: string, transform: (value: string) => string): string {
  const fieldPattern = new RegExp(`(${JSON.stringify(field)}\\s*:\\s*)("(?:\\\\.|[^"\\\\])*")`);
  return raw.replace(fieldPattern, (_match, prefix: string, encoded: string) => {
    const value = JSON.parse(encoded) as string;
    return `${prefix}${JSON.stringify(transform(value))}`;
  });
}

function rewriteHomepageJsonLdText(html: string, locale: HomepageLocale): string {
  return html.replace(
    /(<script\b[^>]*type=["']application\/ld\+json["'][^>]*>)([\s\S]*?)(<\/script>)/gi,
    (match, open: string, raw: string, close: string) => {
      let next = raw;
      if (/\bid=["']?hp-webpage-ld["']?/i.test(open)) {
        next = rewriteJsonLdStringField(next, 'name', () => HOMEPAGE_SEO_TITLES[locale]);
        next = rewriteJsonLdStringField(next, 'description', () => HOMEPAGE_SEO_META[locale].description);
      }

      // Correct only these two known text claims; all other JSON-LD fields,
      // including dates, URLs, and dataset values, stay byte-for-byte intact.
      if (/"knowsAbout"\s*:/i.test(next)) {
        next = next.replace(
          JSON.stringify('Nuovo accordo fiscale frontalieri 2026'),
          JSON.stringify('Nuovo accordo fiscale frontalieri'),
        );
      }
      if (/"@type"\s*:\s*"WebSite"/i.test(next)) {
        next = rewriteJsonLdStringField(next, 'description', (value) =>
          value.replace(/\bnuovo accordo 2026\b/i, 'nuovo accordo'),
        );
      }
      return next === raw ? match : `${open}${next}${close}`;
    },
  );
}

function staticTariffNotice(locale: HomepageLocale, calculatorYear: 2026 | 2027): string {
  const notice = tables2027Notice(locale, calculatorYear);
  const text = [notice.effective, notice.transition].filter(Boolean).join(' ');
  return `<p id="tables-2027-notice" class="mt-2 text-sm text-body" data-tables-2027-notice>${escapeHtml(text)}</p>`;
}

function insertStaticTariffNotice(html: string, locale: HomepageLocale, calculatorYear: 2026 | 2027): string {
  const notice = staticTariffNotice(locale, calculatorYear);
  const existing = /<p\b(?=[^>]*\bdata-tables-2027-notice)[^>]*>[\s\S]*?<\/p>/i;
  if (existing.test(html)) return html.replace(existing, notice);
  const h1 = /<h1\b(?=[^>]*\bid=["']homepage-static-h1["'])[^>]*>[\s\S]*?<\/h1>/i;
  if (!h1.test(html)) throw new Error(`homepage-static-h1 missing in ${locale} root HTML`);
  return html.replace(h1, (match) => `${match}${notice}`);
}

/** Apply the headline-year and calculator-period text after the home shell has been localized. */
export function rewriteHomepageTariffYearHtml(
  html: string,
  locale: HomepageLocale,
  calculatorYear: 2026 | 2027 = BUILD_TARIFF_YEAR,
): string {
  let out = replaceHomepageSeoCopy(html, locale);
  out = localizeHomepageStaticH1(out, locale);
  out = replaceMetaContent(out, 'name', 'citation_title', () => HOMEPAGE_SEO_TITLES[locale]);
  out = replaceMetaContent(out, 'name', 'citation_keywords', (value) =>
    value.replace(/\b2026\b/g, String(HOMEPAGE_HEADLINE_YEAR)),
  );
  out = replaceMetaContent(out, 'name', 'keywords', (value) =>
    value
      .replace(/\bcalcolo imposta alla fonte 2026\b/i, `calcolo imposta alla fonte ${HOMEPAGE_HEADLINE_YEAR}`)
      .replace(/\bnuovo accordo frontalieri 2026\b/gi, 'nuovo accordo frontalieri'),
  );
  out = out.replace(
    'Frontaliere Ticino 2026 — Simulatore Fiscale e Guida Completa',
    `Frontaliere Ticino ${HOMEPAGE_HEADLINE_YEAR} — Simulatore Fiscale e Guida Completa`,
  );
  out = removeAgreementYearFromNonScriptHtml(out);
  out = rewriteHomepageJsonLdText(out, locale);
  return insertStaticTariffNotice(out, locale, calculatorYear);
}

/**
 * Y2/P2c keep the source template in index.html. This final post-emission
 * plugin updates only the four generated home shells after locale rendering.
 */
export function homeTariffHeadlinePlugin(rootDir: string): Plugin {
  return {
    name: 'home-tariff-headline',
    apply: 'build',
    enforce: 'post',
    closeBundle() {
      const distDir = path.join(rootDir, 'dist');
      const pages: Array<{ locale: HomepageLocale; file: string }> = [
        { locale: 'it', file: path.join(distDir, 'index.html') },
        { locale: 'en', file: path.join(distDir, 'en', 'index.html') },
        { locale: 'de', file: path.join(distDir, 'de', 'index.html') },
        { locale: 'fr', file: path.join(distDir, 'fr', 'index.html') },
      ];
      for (const { locale, file } of pages) {
        if (!fs.existsSync(file)) continue;
        const html = fs.readFileSync(file, 'utf8');
        const declaredLocale = homepageLocaleFromUrlReferences(html);
        if (declaredLocale !== locale) {
          throw new Error(`homepage URL references do not identify ${locale} root HTML: ${file}`);
        }
        const updated = rewriteHomepageTariffYearHtml(html, locale);
        if (updated !== html) fs.writeFileSync(file, updated);
      }
    },
  };
}
