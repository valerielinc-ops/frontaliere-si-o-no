import React, { useState } from 'react';
import { editableAmount, formatAmount, parseAmount } from './amount';

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'inputMode'> & {
  value: number;
  onValueChange: (value: number) => void;
};

/**
 * Campo importo. Mentre si scrive resta il testo digitato (senza punti delle
 * migliaia, che cancellando una cifra diventerebbero decimali); a fine modifica
 * mostra il numero formattato.
 */
export default function AmountInput({ value, onValueChange, onFocus, onBlur, ...props }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  // Se il valore cambia da fuori (preset, + e −), il testo digitato non vale piu'.
  const shown = draft === null ? formatAmount(value) : parseAmount(draft) === value ? draft : editableAmount(value);

  return (
    <input
      {...props}
      type="text"
      inputMode="decimal"
      value={shown}
      onFocus={(e) => { setDraft(editableAmount(value)); onFocus?.(e); }}
      onBlur={(e) => { setDraft(null); onBlur?.(e); }}
      onChange={(e) => { setDraft(e.target.value); onValueChange(parseAmount(e.target.value)); }}
    />
  );
}
