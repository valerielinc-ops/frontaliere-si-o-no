import React, { useLayoutEffect, useRef, useState } from 'react';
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
export default function AmountInput({ value, onValueChange, onFocus, onBlur, onPointerDown, ...props }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const focusedByPointer = useRef(false);
  const selectAll = useRef(false);
  // Passando al testo senza punti il browser perde la selezione fatta dal Tab
  // (85000 digitato su «75.000» finiva in coda): si riseleziona.
  useLayoutEffect(() => {
    if (draft === null || !selectAll.current) return;
    selectAll.current = false;
    inputRef.current?.select();
  }, [draft]);
  // Se il valore cambia da fuori (preset, + e −), il testo digitato non vale piu'.
  const shown = draft === null ? formatAmount(value) : parseAmount(draft) === value ? draft : editableAmount(value);

  return (
    <input
      {...props}
      ref={inputRef}
      type="text"
      inputMode="decimal"
      value={shown}
      onPointerDown={(e) => { focusedByPointer.current = true; onPointerDown?.(e); }}
      onFocus={(e) => { selectAll.current = !focusedByPointer.current; setDraft(editableAmount(value)); onFocus?.(e); }}
      onBlur={(e) => { focusedByPointer.current = false; setDraft(null); onBlur?.(e); }}
      onChange={(e) => { setDraft(e.target.value); onValueChange(parseAmount(e.target.value)); }}
    />
  );
}
