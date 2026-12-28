/**
 * V11: on half of the active job pages, the first three related offers and one
 * email invite right after the description. The switch and the halves are in
 * similarTopExperiment.mjs; the app takes both from this markup
 * (services/staticPageFrame.ts), so served page and app cannot disagree.
 */
import { JOB_CATEGORY_LABELS } from '../../services/jobMetaLabels';
import { escHtml } from './htmlEscape';
import { buildProfessionJourneyAlertHref } from './professionJourney';
import type { SimilarTopGroup } from './similarTopExperiment.mjs';

export const SIMILAR_TOP_COUNT = 3;

type Locale = 'it' | 'en' | 'de' | 'fr';

const COPY: Record<Locale, { heading: string; invite: string; cta: string }> = {
  it: {
    heading: 'Annunci simili a questo',
    invite: 'Vuoi ricevere per email altri annunci come questo?',
    cta: 'Avvisami per email',
  },
  en: {
    heading: 'Jobs like this one',
    invite: 'Want to get more jobs like this one by email?',
    cta: 'Email me similar jobs',
  },
  de: {
    heading: 'Stellen wie diese',
    invite: 'Möchtest du weitere Stellen wie diese per E-Mail erhalten?',
    cta: 'Per E-Mail benachrichtigen',
  },
  fr: {
    heading: 'Offres semblables à celle-ci',
    invite: 'Voulez-vous recevoir d’autres offres comme celle-ci par e-mail ?',
    cta: 'M’avertir par e-mail',
  },
};

/**
 * In the head of the pages that carry the block, not in seo-static.css: that
 * sheet arrives after the first paint and the cards would change height.
 */
const SIMILAR_TOP_CSS = '<style>'
  + '.similar-top{margin:12px 0 0;padding:14px;border:1px solid var(--color-edge);border-radius:16px;background:var(--color-surface)}'
  + '.similar-top h2{margin:0 0 10px;font-size:18px;line-height:1.3;font-weight:700;color:var(--color-heading)}'
  + '.similar-top ul{list-style:none;margin:0;padding:0}'
  + '.similar-top .rj{margin:0 0 8px}.similar-top .rj:last-child{margin:0}'
  + '.similar-top .rja{display:flex;align-items:flex-start;gap:12px;min-height:44px;padding:12px;border:1px solid var(--color-edge);border-radius:12px;text-decoration:none}'
  + '.similar-top .rja>img{flex-shrink:0;width:40px;height:40px;object-fit:contain;border:1px solid var(--color-edge);border-radius:8px}'
  + '.similar-top .rjw{flex:1;min-width:0}'
  + '.similar-top .rjt{font-size:14px;line-height:1.3;font-weight:700;color:var(--color-heading)}'
  + '.similar-top .rjs{margin-top:2px;font-size:12px;line-height:1.5;color:var(--color-subtle)}'
  + '.similar-top .rjp{margin-top:4px;font-size:12px;line-height:1.5;font-weight:600;color:var(--color-success)}'
  + '.similar-top-invite{min-height:96px;margin:12px 0;font-size:14px;line-height:20px;color:var(--color-body)}'
  + '.similar-top-invite p{margin:0 0 12px}'
  + '.similar-top-invite a{display:inline-flex;align-items:center;min-height:44px;padding:0 16px;border:1px solid var(--color-accent-border);border-radius:8px;background:var(--color-surface);color:var(--color-accent);font-weight:600;text-decoration:none}'
  + '</style>';

export interface SimilarTopMarkup {
  /** For the end of the head. */
  css: string;
  /** For the tag of `<main>`: the half the page is in, for the app and for the measures. */
  mainAttr: string;
  /** For right after the description and its apply link. */
  section: string;
}

const NONE: SimilarTopMarkup = { css: '', mainAttr: '', section: '' };

/** What the alert form starts from; «Altro» says nothing about the offer, its title does. */
function alertKeyword(category: string, title: string, locale: Locale): string {
  return (category !== 'other' && JOB_CATEGORY_LABELS[category]?.[locale]) || title.trim();
}

/** Every part is the empty string when the page takes no part in the trial. */
export function renderSimilarTop({ group, locale, cards, sectionPath, category, title }: {
  group: SimilarTopGroup | null;
  locale: Locale;
  /** `<li>` of the related offers, as the list at the bottom prints them, without ads. */
  cards: readonly string[];
  /** Job list of the canton, where the alert form is. */
  sectionPath: string;
  category: string;
  title: string;
}): SimilarTopMarkup {
  if (!group) return NONE;
  const mainAttr = ` data-similar-top="${group}"`;
  if (group === 'control' || cards.length === 0) return { ...NONE, mainAttr };
  const copy = COPY[locale];
  const keyword = alertKeyword(category, title, locale);
  // The box keeps its height either way: the app puts its own button there.
  const invite = keyword
    ? `<p>${escHtml(copy.invite)}</p><a href="${escHtml(buildProfessionJourneyAlertHref(sectionPath, keyword))}">${escHtml(copy.cta)}</a>`
    : '';
  return {
    css: SIMILAR_TOP_CSS,
    mainAttr,
    section: `<section class="similar-top"><h2>${escHtml(copy.heading)}</h2>`
      + `<ul>${cards.slice(0, SIMILAR_TOP_COUNT).join('')}</ul></section>`
      + `<div class="similar-top-invite">${invite}</div>`,
  };
}
