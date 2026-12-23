/**
 * Controllo di avviso sui fatti fiscali: riconosce le frasi già smentite,
 * lascia passare quelle corrette e non fa mai fallire la CI.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FISCAL_FACT_FIX, FISCAL_FACT_RULES, findFiscalFactIssues } from '../scripts/ci/lib/fiscalFactRules.mjs';
import { scanSource, siteTextPaths } from '../scripts/ci/check-fiscal-facts-advisory.mjs';
import { ALL_FAQ_HUB } from '../data/faq-hub/index';

const SCRIPT = path.resolve(__dirname, '../scripts/ci/check-fiscal-facts-advisory.mjs');
const ids = (text: string) => findFiscalFactIssues(text).map((issue) => issue.id);

describe('regole sui fatti fiscali', () => {
  it.each([
    ['M1', 'I vecchi frontalieri mantengono il regime fiscale precedente fino al 2033.'],
    ['M9', 'La franchigia doganale è di CHF 300 per persona al giorno.'],
    ['M9', 'The customs duty-free limit is CHF 300 per person per day.'],
    ['M11', 'La NASpI arriva a 1.425 euro al mese e cala del 3% dal 4° mese.'],
    ['M14', 'Il datore di lavoro trattiene al frontaliere il 7,5% per il servizio sanitario italiano.'],
    ['M21', "Il rimborso dell'IVA svizzera (7,7%) si chiede in negozio."],
    ['M24', "Il credito d'imposta va nel quadro CE del modello 730."],
  ])('%s scatta su «%s»', (id, text) => {
    expect(ids(text)).toContain(id);
  });

  it.each([
    'Il regime dei vecchi frontalieri non ha una data di fine: nel 2033 finiscono i versamenti dei Cantoni ai comuni.',
    'La franchigia è di 150 franchi a persona al giorno: oltre, si paga l’IVA su tutto il valore.',
    'In 2026 NASpI has a maximum of €1,584.70 gross a month and falls by 3% from the sixth month.',
    "Nel modello 730 il credito va nel quadro G, rigo G4; il quadro CE serve a chi usa il modello Redditi Persone fisiche.",
  ])('non scatta su «%s»', (text) => {
    expect(ids(text)).toEqual([]);
  });

  it('ogni regola dice qual è il fatto corretto', () => {
    for (const rule of FISCAL_FACT_RULES) {
      expect(FISCAL_FACT_FIX[rule.id as keyof typeof FISCAL_FACT_FIX], rule.id).toBeTruthy();
    }
  });
});

describe('FAQ hub', () => {
  it('nessuna risposta contiene una frase da bloccare, in nessuna lingua', () => {
    const wrong = ALL_FAQ_HUB.flatMap((faq) =>
      Object.entries(faq.answer).flatMap(([locale, answer]) =>
        findFiscalFactIssues(String(answer))
          .filter((issue) => issue.azione === 'blocca')
          .map((issue) => `${faq.id} ${locale} ${issue.id}: ${issue.sentence}`),
      ),
    );
    expect(wrong).toEqual([]);
  });
});

describe('check-fiscal-facts-advisory', () => {
  it('ignora i commenti del codice e indica file e riga', () => {
    const source = [
      "// La franchigia doganale è di CHF 300 per persona al giorno.",
      "'shopping.customsDesc': 'La franchigia doganale è di CHF 300 per persona al giorno.',",
    ].join('\n');
    expect(scanSource(source, 'services/locales/it-x.ts')).toMatchObject([{ file: 'services/locales/it-x.ts', line: 2, id: 'M9' }]);
  });

  it("dell'elenco della PR legge solo i testi del sito", () => {
    expect(siteTextPaths('services/locales/it-fisco.ts\nscripts/x.mjs\nservices/locales/a.test.ts\nservices/locales/logo.png\n')).toEqual([
      'services/locales/it-fisco.ts',
    ]);
  });

  it('esce con 0 anche quando trova frasi sbagliate o manca l’elenco', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fiscal-facts-'));
    try {
      const file = path.join(dir, 'testo.ts');
      writeFileSync(file, "export const x = 'La franchigia doganale è di CHF 300 per persona al giorno.';\n");
      expect(execFileSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' })).toContain('1 frasi da controllare');
      expect(execFileSync(process.execPath, [SCRIPT, '--from-list', path.join(dir, 'manca.txt')], { encoding: 'utf8' })).toContain('0 file letti');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
