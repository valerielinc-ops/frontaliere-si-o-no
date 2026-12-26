/**
 * Quali campi di un documento alert legge davvero il sender?
 *
 * Analisi statica (AST) che parte da `scripts/send-job-alerts.mjs` e segue
 * l'oggetto alert dentro le funzioni a cui viene passato, anche importate e anche
 * quando il parametro ha un altro nome (`hasStoredJobAlertConsent(data)`). Serve a
 * `job-alert-send-fields.test.ts`: la query del sender proietta un elenco di campi,
 * e un campo letto ma non proiettato vale `undefined` SENZA errore — per consenso,
 * pausa o cadenza vorrebbe dire inviare o tacere per il motivo sbagliato.
 *
 * È volutamente larga: un campo in più è un falso allarme che si legge, uno in meno
 * è il difetto. Quello che non sa seguire lo riporta (`dynamic`, `unresolved`).
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ELEMENT = 'element';
const COLLECTION = 'collection';
const SAME_COLLECTION = new Set(['filter', 'slice', 'sort', 'concat', 'reverse', 'toSorted']);
const CALLBACK_METHODS = new Set(['filter', 'map', 'forEach', 'some', 'every', 'find', 'findIndex', 'flatMap', 'sort', 'toSorted']);
// Lettori con il nome del campo in un argomento: `firstNonBlank(alert, ['a', 'b'])`.
const FIELD_LIST_READERS = new Map([['firstNonBlank', 1]]);

const isFunction = (node) => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)
  || ts.isArrowFunction(node) || ts.isMethodDeclaration(node);

export function collectAlertFieldReads(rootDir, entry, { overrides = {} } = {}) {
  const files = new Map();
  const reads = new Map();
  const assigned = new Set();
  const dynamic = new Set();
  const unresolved = new Set();
  const visited = new Set();

  function load(file) {
    if (files.has(file)) return files.get(file);
    const text = overrides[file] ?? fs.readFileSync(path.join(rootDir, file), 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);
    const info = { file, source, values: new Map(), imports: new Map(), stars: [] };
    files.set(file, info);
    const target = (specifier) => (specifier.startsWith('.') ? path.normalize(path.join(path.dirname(file), specifier)) : null);
    for (const statement of source.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name) info.values.set(statement.name.text, statement);
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && declaration.initializer) info.values.set(declaration.name.text, declaration.initializer);
        }
      }
      const specifier = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier
        ? target(statement.moduleSpecifier.text) : null;
      if (!specifier) continue;
      const clause = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
      if (clause?.elements) {
        for (const element of clause.elements) {
          info.imports.set(element.name.text, { file: specifier, name: (element.propertyName || element.name).text });
        }
      } else if (ts.isExportDeclaration(statement)) info.stars.push(specifier);
    }
    return info;
  }

  function resolve(info, name) {
    if (info.values.has(name)) return { info, node: info.values.get(name) };
    const imported = info.imports.get(name);
    if (imported) return resolve(load(imported.file), imported.name);
    for (const star of info.stars) {
      const found = resolve(load(star), name);
      if (found) return found;
    }
    return null;
  }

  const unwrap = (node) => {
    let current = node;
    while (current && (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current)
      || ts.isAwaitExpression(current))) current = current.expression;
    return current;
  };

  function strings(info, raw) {
    const node = unwrap(raw);
    if (!node) return null;
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isArrayLiteralExpression(node)) {
      const parts = node.elements.map((element) => strings(info, element));
      return parts.every(Boolean) ? parts.flat() : null;
    }
    if (ts.isCallExpression(node) && node.expression.getText(info.source) === 'Object.freeze') return strings(info, node.arguments[0]);
    if (ts.isIdentifier(node)) {
      const found = resolve(info, node.text);
      return found ? strings(found.info, found.node) : null;
    }
    return null;
  }

  function kindOf(raw, env) {
    const node = unwrap(raw);
    if (!node) return null;
    if (ts.isIdentifier(node)) {
      if (env.has(node.text)) return env.get(node.text);
      return node.text === 'alert' ? ELEMENT : node.text === 'alerts' ? COLLECTION : null;
    }
    if (ts.isPropertyAccessExpression(node)) return node.name.text === 'alert' ? ELEMENT : node.name.text === 'alerts' ? COLLECTION : null;
    if (ts.isElementAccessExpression(node)) return kindOf(node.expression, env) === COLLECTION ? ELEMENT : null;
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
      return kindOf(node.left, env) || kindOf(node.right, env);
    }
    if (ts.isConditionalExpression(node)) return kindOf(node.whenTrue, env) || kindOf(node.whenFalse, env);
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.some((property) => ts.isSpreadAssignment(property) && kindOf(property.expression, env) === ELEMENT) ? ELEMENT : null;
    }
    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.some((element) => (ts.isSpreadElement(element)
        ? kindOf(element.expression, env) === COLLECTION : kindOf(element, env) === ELEMENT)) ? COLLECTION : null;
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && SAME_COLLECTION.has(node.expression.name.text)) return kindOf(node.expression.expression, env);
    return null;
  }

  function record(info, field, node) {
    const { line } = info.source.getLineAndCharacterOfPosition(node.getStart(info.source));
    if (!reads.has(field)) reads.set(field, new Set());
    reads.get(field).add(`${info.file}:${line + 1}`);
  }

  /** Lega un parametro o una variabile (anche destrutturata) al tipo del suo valore. */
  function bind(info, name, kind, env, properties = null) {
    if (ts.isIdentifier(name)) { env.set(name.text, kind); return; }
    if (!ts.isObjectBindingPattern(name)) return;
    for (const element of name.elements) {
      const key = (element.propertyName || element.name).getText(info.source);
      if (kind === ELEMENT) {
        if (element.dotDotDotToken) dynamic.add(`${info.file}: ...${key}`);
        else record(info, key, element);
      }
      if (ts.isIdentifier(element.name)) {
        const byName = key === 'alert' ? ELEMENT : key === 'alerts' ? COLLECTION : null;
        env.set(element.name.text, properties?.get(key) || byName);
      }
    }
  }

  function enter(info, fn, bindings, outer = new Map()) {
    const env = new Map(outer);
    fn.parameters.forEach((parameter, index) => {
      const binding = bindings[index];
      const fallback = ts.isIdentifier(parameter.name) && parameter.name.text === 'alert' ? ELEMENT
        : ts.isIdentifier(parameter.name) && parameter.name.text === 'alerts' ? COLLECTION : null;
      bind(info, parameter.name, binding?.kind || fallback, env, binding?.properties);
      if (parameter.initializer) visit(info, parameter.initializer, env);
    });
    if (fn.body) visit(info, fn.body, env);
  }

  function call(info, node, env) {
    const callee = unwrap(node.expression);
    const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
    const onCollection = method && CALLBACK_METHODS.has(method) && kindOf(callee.expression, env) === COLLECTION;
    const bindings = node.arguments.map((argument) => {
      const value = unwrap(argument);
      const kind = kindOf(value, env);
      if (kind) return { kind };
      if (!ts.isObjectLiteralExpression(value)) return null;
      const properties = new Map();
      for (const property of value.properties) {
        const valueKind = ts.isShorthandPropertyAssignment(property) ? kindOf(property.name, env)
          : ts.isPropertyAssignment(property) ? kindOf(property.initializer, env) : null;
        const byName = property.name?.getText(info.source);
        const named = byName === 'alert' ? ELEMENT : byName === 'alerts' ? COLLECTION : null;
        if (valueKind || named) properties.set(byName, valueKind || named);
      }
      return properties.size > 0 ? { kind: null, properties } : null;
    });

    visit(info, node.expression, env);
    node.arguments.forEach((argument) => {
      const value = unwrap(argument);
      if (onCollection && isFunction(value)) {
        enter(info, value, method.toLowerCase().includes('sort') ? [{ kind: ELEMENT }, { kind: ELEMENT }] : [{ kind: ELEMENT }], env);
      } else visit(info, argument, env);
    });

    if (!bindings.some(Boolean)) return;
    if (!ts.isIdentifier(callee)) return; // push/add/has/get, Object.assign…: non leggono campi
    if (FIELD_LIST_READERS.has(callee.text) && bindings[0]?.kind === ELEMENT) {
      const fields = strings(info, node.arguments[FIELD_LIST_READERS.get(callee.text)]);
      if (fields) fields.forEach((field) => record(info, field, node));
      else dynamic.add(`${info.file}: ${node.getText(info.source)}`);
      return;
    }
    if (['String', 'Boolean', 'Set', 'Map'].includes(callee.text)) return;
    const found = resolve(info, callee.text);
    if (!found || !isFunction(found.node)) {
      if (!env.has(callee.text) || bindings.some((binding) => binding?.kind)) unresolved.add(`${info.file}: ${callee.text}`);
      return;
    }
    const key = `${found.info.file}#${callee.text}#${JSON.stringify(bindings.map((binding) => binding && [binding.kind, [...(binding.properties || [])]]))}`;
    if (visited.has(key)) return;
    visited.add(key);
    enter(found.info, found.node, bindings);
  }

  function visit(info, node, env) {
    if (isFunction(node)) { enter(info, node, [], env); return; }
    if (ts.isBlock(node)) {
      const scope = new Map(env);
      ts.forEachChild(node, (child) => visit(info, child, scope));
      return;
    }
    if (ts.isCallExpression(node)) { call(info, node, env); return; }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      visit(info, node.initializer, env);
      const kind = kindOf(node.initializer, env);
      // `const alert = snap.data()` resta un alert per nome: `null` lo nasconderebbe.
      if (kind || !['alert', 'alerts'].includes(node.name.getText(info.source))) bind(info, node.name, kind, env);
      return;
    }
    if (ts.isForOfStatement(node)) {
      const scope = new Map(env);
      visit(info, node.expression, env);
      if (ts.isVariableDeclarationList(node.initializer) && kindOf(node.expression, env) === COLLECTION) {
        bind(info, node.initializer.declarations[0].name, ELEMENT, scope);
      }
      visit(info, node.statement, scope);
      return;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isPropertyAccessExpression(node.left) && kindOf(node.left.expression, env) === ELEMENT) {
      assigned.add(node.left.name.text);
      visit(info, node.right, env);
      return;
    }
    if (ts.isPropertyAccessExpression(node) && kindOf(node.expression, env) === ELEMENT) record(info, node.name.text, node);
    if (ts.isElementAccessExpression(node) && kindOf(node.expression, env) === ELEMENT) {
      const fields = strings(info, node.argumentExpression);
      if (fields) fields.forEach((field) => record(info, field, node));
      else dynamic.add(`${info.file}: ${node.getText(info.source)}`);
    }
    ts.forEachChild(node, (child) => visit(info, child, env));
  }

  const main = load(entry);
  visit(main, main.source, new Map());
  return { reads, assigned, dynamic, unresolved, files: [...files.keys()] };
}
