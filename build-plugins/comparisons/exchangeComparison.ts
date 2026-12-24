import { renderComparisonTable, type ComparisonLocale } from './comparisonTable';

export const EXCHANGE_COMPARISON_PATH = '/compara-servizi/cambio-franco-euro';
export const EXCHANGE_COMPARISON_TABLE_ID = 'exchange-fee-comparison';

// Hypothetical values for the editorial example, independent of the rate snapshot.
function renderExchangeExample(locale: string, labels: {
 caption: string;
 headers: [string, string, string];
 rows: [string, string, string, string, string, string];
}): string {
 const budgetChf = 1000;
 const referenceEurPerChf = 1 / 0.8;
 const spread = 0.01;
 const feeEur = 5;
 const feeChf = 4;
 const referenceEur = budgetChf * referenceEurPerChf;
 const offeredEurPerChf = referenceEurPerChf * (1 - spread);
 const afterFeeEur = budgetChf * offeredEurPerChf - feeEur;
 const afterFeeChf = (budgetChf - feeChf) * offeredEurPerChf;
 const money = (value: number, unit: 'CHF' | 'EUR') => new Intl.NumberFormat(locale, {
  style: 'currency',
  currency: unit,
  currencyDisplay: 'code',
 }).format(value);
 const values = [
  [money(budgetChf, 'CHF'), money(budgetChf, 'CHF')],
  [money(referenceEur, 'EUR'), money(referenceEur, 'EUR')],
  [money(spread * referenceEur, 'EUR'), money(spread * (budgetChf - feeChf) * referenceEurPerChf, 'EUR')],
  [money(feeEur, 'EUR'), money(feeChf, 'CHF')],
  [money(afterFeeEur, 'EUR'), money(afterFeeChf, 'EUR')],
  [money((referenceEur - afterFeeEur) / referenceEurPerChf, 'CHF'), money((referenceEur - afterFeeChf) / referenceEurPerChf, 'CHF')],
 ];
 return renderComparisonTable({
  id: EXCHANGE_COMPARISON_TABLE_ID,
  caption: labels.caption,
  columns: labels.headers,
  rows: labels.rows.map((label, i) => [label, ...values[i]]),
 });
}

/**
 * Confronto fra le due commissioni, una volta sola: lo leggono la pagina servita
 * (`SECTION_EDITORIAL`) e, dopo una navigazione interna, la SPA (`ComparisonBlocks`).
 */
export const EXCHANGE_COMPARISON: Record<ComparisonLocale, string[]> = {
 it: [
 '<h2 class="s-FoMhWG">Cambio franco-euro: confronta gli euro ricevuti</h2>',
 '<p>A parità di CHF spesi, conviene il preventivo che accredita più EUR. Confronta importo, tipo di conto, modalità di invio, data e ora. Verifica che il totale includa anche eventuali costi di trasferimento o di incasso.</p>',
 '<h2 class="s-FoMhWG">Quanto incidono spread e commissioni</h2>',
 '<p>In questo esempio ipotetico, 1 EUR vale 0,80 CHF, quindi 1 CHF vale 1,25 EUR. Lo spread dell’1% riduce il tasso in EUR per CHF. Non ci sono altri costi.</p>',
 renderExchangeExample('it-IT', {
  caption: 'Esempio ipotetico con lo stesso budget in CHF',
  headers: ['Voce', 'Commissione in EUR dopo il cambio', 'Commissione in CHF prima del cambio'],
  rows: ['Budget speso', 'Controvalore al riferimento', 'Costo dello spread', 'Commissione fissa', 'Importo ricevuto', 'Costo totale al tasso di riferimento'],
 }),
 '<p>Se la commissione è in EUR, sottraila dopo aver convertito i CHF al tasso offerto. Se è in CHF e viene trattenuta dal budget, sottraila prima di convertire. Per esprimere il costo totale in CHF, confronta il controvalore di riferimento e gli EUR ricevuti, poi riconverti la differenza al riferimento.</p>',
 '<p class="s-tTvoK-">Come riferimento storico, il 21 dicembre 2026 la BCE indicava 0,9277 CHF per 1 EUR, cioè circa 1,0779 EUR per CHF. Il riferimento BCE è informativo. Il calcolatore usa il suo snapshot e, se il cambio non è aggiornato, il valore disponibile può risalire a una data precedente. Consulta <a class="s-OsohZU" href="/cambio-franco-euro/">Cambio franco-euro oggi</a> e i <a class="s-OsohZU" href="https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html" rel="noopener">tassi di riferimento BCE</a>.</p>',
 ],
 en: [
 '<h2 class="s-FoMhWG">CHF to EUR: compare how much arrives</h2>',
 '<p>For the same total spent in CHF, choose the quote that delivers more EUR. Compare the amount, account type, transfer method, date and time. Include any transfer or recipient fees in the comparison.</p>',
 '<h2 class="s-FoMhWG">How the spread and fees affect the transfer</h2>',
 '<p>In this hypothetical example, 1 EUR equals 0.80 CHF, so 1 CHF equals 1.25 EUR. The 1% spread lowers the rate in EUR per CHF. There are no other charges.</p>',
 renderExchangeExample('en-GB', {
  caption: 'Hypothetical example with the same CHF budget',
  headers: ['Item', 'EUR fee after conversion', 'CHF fee before conversion'],
  rows: ['Budget spent', 'Value at the reference rate', 'Cost of the spread', 'Fixed fee', 'Amount received', 'Total cost at the reference rate'],
 }),
 '<p>For a fee in EUR, subtract it after converting the CHF at the offered rate. If the fee is in CHF and comes out of the budget, subtract it before converting. To express the total cost in CHF, compare the reference value with the EUR received and convert the difference at the reference rate.</p>',
 '<p class="s-tTvoK-">On 21 December 2026 the ECB published a historical reference of 0.9277 CHF per EUR, or about 1.0779 EUR per CHF. The ECB rate is for reference. The calculator uses its own snapshot, which may show an earlier date when an updated rate is unavailable. See <a class="s-OsohZU" href="/en/chf-eur-exchange/">CHF to EUR today</a> and the <a class="s-OsohZU" href="https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html" rel="noopener">ECB reference rates</a>.</p>',
 ],
 de: [
 '<h2 class="s-FoMhWG">CHF in EUR wechseln: Was kommt an?</h2>',
 '<p>Bei gleichen Gesamtausgaben in CHF ist das Angebot mit der höheren Gutschrift in EUR günstiger. Vergleichen Sie Betrag, Konto, Überweisungsart, Datum und Uhrzeit. Rechnen Sie mögliche Überweisungs- oder Empfangsgebühren mit ein.</p>',
 '<h2 class="s-FoMhWG">So wirken sich Kursabschlag und Gebühren aus</h2>',
 '<p>In diesem Rechenbeispiel entspricht 1 EUR 0,80 CHF. Damit entspricht 1 CHF 1,25 EUR. Der Abschlag von 1 % senkt den Kurs in EUR je CHF. Weitere Gebühren fallen in diesem Beispiel nicht an.</p>',
 renderExchangeExample('de-DE', {
  caption: 'Rechenbeispiel mit gleichem Budget in CHF',
  headers: ['Posten', 'Gebühr in EUR nach dem Wechsel', 'Gebühr in CHF vor dem Wechsel'],
  rows: ['Gesamtausgabe', 'Gegenwert zum Referenzkurs', 'Kosten des Kursabschlags', 'Festgebühr', 'Gutschrift', 'Gesamtkosten zum Referenzkurs'],
 }),
 '<p>Eine Gebühr in EUR ziehen Sie nach der Umrechnung zum angebotenen Kurs ab. Wird eine CHF-Gebühr vom Budget einbehalten, ziehen Sie diese vor dem Wechsel ab. Für die Gesamtkosten in CHF rechnen Sie die Differenz zwischen dem Referenzwert und der Gutschrift zum Referenzkurs zurück.</p>',
 '<p class="s-tTvoK-">Am 21. Dezember 2026 veröffentlichte die EZB einen Referenzkurs von 0,9277 CHF je EUR, also rund 1,0779 EUR je CHF. Der EZB-Kurs dient der Information. Der Rechner nutzt seinen gespeicherten Kursstand, der ohne Aktualisierung ein früheres Datum haben kann. Siehe <a class="s-OsohZU" href="/de/franken-euro-kurs/">CHF-EUR-Kurs heute</a> und die <a class="s-OsohZU" href="https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html" rel="noopener">EZB-Referenzkurse</a>.</p>',
 ],
 fr: [
 '<h2 class="s-FoMhWG">Change CHF/EUR : comparez les euros reçus</h2>',
 '<p>À dépense totale égale en CHF, le meilleur devis est celui qui crédite le plus d’EUR. Comparez le montant, le type de compte, le mode de transfert, la date et l’heure. Incluez les éventuels frais de transfert et de réception.</p>',
 '<h2 class="s-FoMhWG">Effet de la marge de change et des frais</h2>',
 '<p>Dans cet exemple fictif, 1 EUR vaut 0,80 CHF, donc 1 CHF vaut 1,25 EUR. La marge de 1 % réduit le taux exprimé en EUR par CHF. Aucun autre frais n’est appliqué dans cet exemple.</p>',
 renderExchangeExample('fr-FR', {
  caption: 'Exemple fictif avec le même budget en CHF',
  headers: ['Poste', 'Frais en EUR après conversion', 'Frais en CHF avant conversion'],
  rows: ['Budget dépensé', 'Contre-valeur au taux de référence', 'Coût de la marge', 'Frais fixes', 'Montant reçu', 'Coût total au taux de référence'],
 }),
 '<p>Déduisez des frais en EUR après avoir converti les CHF au taux proposé. Si des frais en CHF sont prélevés sur le budget, déduisez-les avant la conversion. Pour obtenir le coût total en CHF, convertissez au taux de référence l’écart entre la contre-valeur de référence et le montant reçu en EUR.</p>',
 '<p class="s-tTvoK-">Le 21 décembre 2026, la BCE publiait un taux de référence de 0,9277 CHF par EUR, soit environ 1,0779 EUR par CHF. Le taux de la BCE est indicatif. Le calculateur utilise son propre taux enregistré, qui peut dater d’un jour antérieur faute d’actualisation. Consultez <a class="s-OsohZU" href="/fr/change-franc-euro/">le taux CHF/EUR du jour</a> et les <a class="s-OsohZU" href="https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html" rel="noopener">taux de référence de la BCE</a>.</p>',
 ],
};
