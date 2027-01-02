import { hasStaticNoDescFiller } from '../packages/articles/engine/shared/descriptionFiller';

/**
 * The box that sends the reader of a news article to the practical guides.
 *
 * Deaths and violence get no invitation. The build has already judged the
 * article and left its verdict in the page (the same mark that keeps the
 * invitation out of the meta description), so the client only reads it.
 */
export function showsNewsBanner(
  article: { id: string; category?: string },
  doc: Parameters<typeof hasStaticNoDescFiller>[0] | undefined = typeof document === 'undefined' ? undefined : document,
): boolean {
  if (article.category !== 'novita') return false;
  return !(doc && hasStaticNoDescFiller(doc, article.id));
}
