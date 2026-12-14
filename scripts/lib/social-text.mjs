/** Truncate display copy without exceeding its limit or splitting a surrogate pair. */
export function truncateAtWordBoundary(value, maxLength) {
  const text = String(value ?? '');
  const requestedLimit = Number(maxLength);
  const limit = Number.isFinite(requestedLimit) ? Math.max(0, Math.floor(requestedLimit)) : text.length;
  if (text.length <= limit) return text;
  if (limit === 0) return '';

  const contentLimit = limit - 1;
  let cut = '';
  for (const character of text) {
    if (cut.length + character.length > contentLimit) break;
    cut += character;
  }
  const lastSpace = cut.lastIndexOf(' ');
  const content = (lastSpace > limit * 0.6 ? cut.slice(0, lastSpace) : cut).trim();
  return `${content}…`;
}
