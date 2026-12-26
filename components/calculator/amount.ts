/**
 * Importi scritti a mano nei campi stipendio: virgola o punto per i decimali,
 * apostrofo, spazio, punto o virgola per le migliaia («85000,50», «85'000»,
 * «85.000»). Un separatore seguito da una o due cifre e' decimale, altrimenti
 * separa le migliaia.
 */
export function parseAmount(text: string): number {
  const cleaned = text.replace(/[^0-9.,]/g, '');
  const lastSeparator = Math.max(cleaned.lastIndexOf('.'), cleaned.lastIndexOf(','));
  let integerPart = cleaned;
  let decimals = '';
  if (lastSeparator >= 0) {
    const head = cleaned.slice(0, lastSeparator);
    const tail = cleaned.slice(lastSeparator + 1);
    // «85000,505»: senza gruppi a sinistra il separatore non puo' essere di migliaia.
    if (tail.length <= 2 || /^\d{4,}$/.test(head)) {
      integerPart = head;
      decimals = tail;
    }
  }
  const value = Number(`${integerPart.replace(/[.,]/g, '') || '0'}.${decimals || '0'}`);
  return Math.round(value * 100) / 100;
}

/** Testo del campo a riposo: «85.000» oppure «85.000,50». */
export function formatAmount(value: number): string {
  if (!value) return '';
  return value.toLocaleString('it-IT', Number.isInteger(value) ? undefined : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Testo del campo mentre si scrive: senza separatori di migliaia. */
export function editableAmount(value: number): string {
  return value ? String(value).replace('.', ',') : '';
}
