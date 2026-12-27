/**
 * Un testo tradotto calcolato dentro `useMemo` va ricalcolato quando i
 * dizionari arrivano: `t` ha sempre la stessa identità, quindi come dipendenza
 * non basta. Senza `revision` di `useTranslation()` la home EN/DE/FR teneva le
 * voci «Cambio Valuta» e «Scadenze Fiscali» calcolate prima del caricamento.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(file);
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

/** La funzione locale che `name` indica nel punto `from`, secondo lo scope. */
function localFunction(name: string, from: ts.Node): ts.Node | undefined {
  for (let scope: ts.Node | undefined = from.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((p) => p.name.getText() === name)) return undefined;
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement.body;
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.name.getText() !== name) continue;
        const value = declaration.initializer;
        return value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) ? value.body : undefined;
      }
    }
  }
  return undefined;
}

/** `t` qui è il traduttore, non un parametro o una variabile con lo stesso nome. */
function isTranslator(from: ts.Node): boolean {
  for (let scope: ts.Node | undefined = from.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((p) => p.name.getText() === 't')) return false;
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      if (statement.declarationList.declarations.some((d) => d.name.getText() === 't')) return false;
    }
  }
  return true;
}

function translates(node: ts.Node, seen = new Set<ts.Node>()): boolean {
  if (ts.isCallExpression(node)) {
    if (node.arguments.some((arg) => ts.isIdentifier(arg) && arg.text === 't' && isTranslator(arg))) return true;
    if (ts.isIdentifier(node.expression)) {
      if (node.expression.text === 't' && isTranslator(node)) return true;
      const body = localFunction(node.expression.text, node);
      if (body && !seen.has(body)) {
        seen.add(body);
        if (translates(body, seen)) return true;
      }
    }
  }
  return ts.forEachChild(node, (child) => translates(child, seen) || undefined) ?? false;
}

export function staleTranslationMemos(file: string, text: string): string[] {
  if (!/\buseTranslation\b/.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && /^(React\.)?useMemo$/.test(node.expression.getText())) {
      const [callback, deps] = node.arguments;
      if (callback && deps && translates(callback) && !/revision/i.test(deps.getText())) {
        found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('traduzioni memorizzate', () => {
  it('riconosce un memo che traduce, anche attraverso una funzione locale', () => {
    const code = `
      const { t, revision } = useTranslation();
      const items = () => [t('a')];
      const stale = useMemo(() => items(), [t]);
      const fresh = useMemo(() => items(), [t, revision]);
      const other = useMemo(() => [1], [t]);
    `;
    expect(staleTranslationMemos('x.tsx', code)).toEqual(['x.tsx:4']);
  });

  it('ogni useMemo che traduce dipende dalla revisione dei dizionari', () => {
    const files = ['App.tsx', ...sourceFiles('components'), ...sourceFiles('hooks')];
    expect(files.flatMap((file) => staleTranslationMemos(file, readFileSync(path.join(ROOT, file), 'utf8')))).toEqual([]);
  });
});
