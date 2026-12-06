/** A query or fragment on the initial browser document does not establish a destination. */
export function isBlankPageUrl(url) {
  return String(url || '').split(/[?#]/, 1)[0] === 'about:blank';
}
