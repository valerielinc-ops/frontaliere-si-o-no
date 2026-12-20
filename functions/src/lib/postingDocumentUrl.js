export function isPostingDocumentUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && !url.username && !url.password && /\.(?:pdf|docx?|odt|rtf)$/i.test(url.pathname);
  } catch {
    return false;
  }
}
