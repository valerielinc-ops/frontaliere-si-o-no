type Translate = (key: string) => string;

/**
 * Testo di una voce del dettaglio. Il motore passa i parametri dopo la chiave,
 * separati da `|` (`calc.sourceCHPartial|R0`), e piu' note separate da `||`. Il
 * significato del parametro dipende dalla chiave: codice della tariffa, importo
 * mensile o aliquota.
 */
export function formatBreakdownKey(key: string, t: Translate): string {
  if (!key) return '';
  if (key.includes('||')) {
    return key.split('||').map((part) => formatBreakdownKey(part.trim(), t)).filter(Boolean).join('. ');
  }

  const [baseKey, ...params] = key.split('|');
  const translated = t(baseKey);
  if (translated === baseKey || params.length === 0) return translated;

  switch (baseKey) {
    case 'calc.healthInsuranceDesc':
      // [premio mensile a persona, persone]
      return `${translated} (CHF ${params[0]}/mese × ${params[1]} ${t('calc.familyMembers')})`;
    case 'calc.sourceCHPartial':
      // [codice della tariffa alla fonte, es. R0]: non e' un'aliquota
      return `${translated} (${t('calc.table')} ${params[0]})`;
    case 'calc.ssnHealthTaxDesc':
    case 'calc.ssnHealthTaxNote':
      // [EUR al mese, aliquota facoltativa]
      return `${translated}: €${params[0]}${t('mobileCalc.perMonth')}${params[1] ? ` (${params[1]}%)` : ''}`;
    default:
      // [aliquota, tabella]
      return `${translated}. ${params.map((p, i) => (i === 0 ? `${t('calc.estimatedRate')}: ${p}%` : `${t('calc.table')}: ${p}`)).join('. ')}.`;
  }
}
