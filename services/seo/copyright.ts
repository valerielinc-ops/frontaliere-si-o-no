export const COPYRIGHT_YEAR = new Date().getUTCFullYear();
export const COPYRIGHT_NOTICE = `© 2024–${COPYRIGHT_YEAR} Frontaliere Ticino. Tutti i diritti riservati.`;

/** Keep authored HTML literal for source readers, then stamp the UTC build year. */
export function renderCurrentCopyrightHtml(html: string): string {
  return html.replace(
    /© 2024–\d{4}(?= Frontaliere Ticino\. Tutti i diritti riservati\.)/g,
    `© 2024–${COPYRIGHT_YEAR}`,
  );
}

/** Update only schema fields named copyrightNotice, preserving parser-friendly source literals. */
export function withCurrentCopyrightNotice<T>(value: T): T {
  const visit = (entry: unknown, key?: string): unknown => {
    if (key === 'copyrightNotice' && typeof entry === 'string') return COPYRIGHT_NOTICE;
    if (Array.isArray(entry)) return entry.map((item) => visit(item));
    if (entry && typeof entry === 'object') {
      return Object.fromEntries(
        Object.entries(entry).map(([childKey, child]) => [childKey, visit(child, childKey)]),
      );
    }
    return entry;
  };
  return visit(value) as T;
}
