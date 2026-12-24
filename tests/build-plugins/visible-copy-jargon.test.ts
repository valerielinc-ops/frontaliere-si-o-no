/**
 * Il testo che il visitatore legge non nomina sistemi interni né usa gergo da
 * addetti ai lavori: Firestore, pipeline, crawler, cluster, Cloud Function,
 * «snapshot». Si controllano le frasi (letterali con almeno uno spazio) dei
 * generatori di pagina; nomi di file, variabili e messaggi di log non contano.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const LOCALES = ['it', 'en', 'de', 'fr'];
const GENERATORS = [
  'build-plugins/shared/publishedMeasurements.mjs',
  'build-plugins/borderMunicipalityPagesPlugin.ts',
  'build-plugins/borderWaitPagesPlugin.ts',
  'build-plugins/plateAuctionsPagesPlugin.ts',
  'build-plugins/jobMarketSnapshotPlugin.ts',
  'build-plugins/weeklyEmployersPlugin.ts',
  ...LOCALES.flatMap((locale) => [`services/locales/${locale}-seo-links.ts`, `services/locales/${locale}-job-market.ts`]),
];

const JARGON = /\b(firestore|pipelines?|crawlers?|clusters?|cloud functions?|snapshots?|providers?)\b|instantané|momentaufnahme|registry-plus|inventoryCompleteness|not-verified/i;

/** Vero per le stringhe che finiscono nei log o in un errore, non in pagina. */
function isDiagnostic(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    if (ts.isThrowStatement(current)) return true;
    if (ts.isCallExpression(current) || ts.isNewExpression(current)) {
      if (/^(console\.|logger\.)|(^|\.)(log|warn|error)$|Error$/.test(current.expression.getText())) return true;
    }
  }
  return false;
}

function jargonSentences(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(resolve(__dirname, '../..', file), 'utf8'), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const text = node.text.replace(/<[^<>]*>/g, ' ').trim();
      const match = /\s/.test(text) ? JARGON.exec(text) : null;
      if (match && !isDiagnostic(node)) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        found.push(`${file}:${line} «${text.slice(Math.max(0, match.index - 60), match.index + 60)}»`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('testo visibile dei generatori senza gergo interno', () => {
  it.each(GENERATORS)('%s', (file) => {
    expect(jargonSentences(file)).toEqual([]);
  });
});
