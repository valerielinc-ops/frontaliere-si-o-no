/**
 * Percentuale italiana con l'articolo giusto: «il 9,8 %», «l'8,9 %», «lo 0,5 %».
 * Le cifre vengono dal motore di calcolo e cambiano: un «il» scritto a mano
 * davanti al numero diventa sbagliato appena il valore comincia per 8 o 11.
 */
type Preposition = 'il' | 'del' | 'al' | 'dal';

const FORMS: Record<Preposition, { base: string; elided: string; lo: string }> = {
  il: { base: 'il ', elided: "l'", lo: 'lo ' },
  del: { base: 'del ', elided: "dell'", lo: 'dello ' },
  al: { base: 'al ', elided: "all'", lo: 'allo ' },
  dal: { base: 'dal ', elided: "dall'", lo: 'dallo ' },
};

export function italianPercent(value: number, preposition: Preposition, digits = 1, unit = ' %'): string {
  const text = value.toLocaleString('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const whole = Number(text.split(',')[0]);
  const form = FORMS[preposition];
  const article = whole === 0 ? form.lo
    : whole === 1 || whole === 8 || whole === 11 || (whole >= 80 && whole < 90) ? form.elided
      : form.base;
  return `${article}${text}${unit}`;
}
