import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

import { collectSourceModuleFiles, importedSourceModules, JOBS_SEO_FINGERPRINT_INERT_MODULES } from '../../build-plugins/shared/incrementalHtmlReuse.mjs';
import { stripSourceComments } from './source-comments.mjs';

/**
 * Digest of the code that writes an expired-job page: the marked part of the
 * jobs plugin, the functions and tables of the plugin it uses, however far
 * away, and the modules behind all of them. It is in the name of the ledger
 * (scripts/ci/expired-archive-plan.mjs), so the first build after a change
 * finds none and renders every page. Read from the source: what the pages use
 * tomorrow counts without being listed anywhere. Only what cannot change the
 * text of a page kept online is named, below, to be left out.
 *
 * The JSON tables are in the ledger (computeJobsSeoRenderDataDigest); the state
 * of a build is not code. tests/expired-archive-revision.test.ts looks at the
 * pages themselves.
 */
const PLUGIN = 'build-plugins/jobsSeoPagesPlugin.ts';
const BEGIN = '// BEGIN expired page\n';
const END = '// END expired page\n';

const HELPERS_WITHOUT_TEXT = new Set([
  // Whether a page is written, and where.
  'expiredPathRecoveredByWorker', 'expiredArchiveRouteReplacesRegistry', '__slArchiveRoute', 'expiredRouteWritable',
  'expiredOffensiveAliasTargetStaysStatic', 'recordOffensiveAliasTarget', 'retainUnclaimedArchiveRoutes',
  'expiredJobEdgeSectionForPath',
  // Which pages have visits: the ledger compares the answer.
  'expiredTrafficPaths',
  // The suggested jobs, which may be a day behind.
  'selectRecentJobs', 'activeCanonicalJobHref', 'expiredRelatedItemCacheFor',
  // Never kept: pages without a title, and those with a JobPosting.
  'landingForRoute', 'landingBodyHtml', 'replaceJobPostingJsonLdWithChange',
]);

const MODULES_WITHOUT_TEXT = new Set([
  // The suggested jobs.
  'build-plugins/shared/expiredRelatedJobsHtml.ts',
  'build-plugins/shared/jobCardHtml.ts',
  // Indexable pages only (JobPosting, sitemap, archive index): never kept.
  'build-plugins/shared/jobPostingSchema.ts',
  'build-plugins/shared/expiredArchiveIndex.ts',
  // Addresses: the ledger compares them.
  'build-plugins/shared/expiredArchiveRoute.ts',
  'build-plugins/shared/expiredDemandRoutes.ts',
  // Pages served by the Worker, not by a shard.
  'build-plugins/shared/expiredJobEdgePolicy.mjs',
  'scripts/lib/expired-job-edge-dataset.mjs',
]);

/** Modules those above are imported by, when it is not the plugin. */
const INERT = {
  ...JOBS_SEO_FINGERPRINT_INERT_MODULES,
  'build-plugins/shared/jobPostingSchema.ts': ['build-plugins/shared/archivedJobPosting.ts'],
};

const plain = (source) => stripSourceComments(source).replace(/\s+/g, ' ').trim();
const read = (rootDir, file) => fs.readFileSync(path.join(rootDir, file), 'utf8');

function typeChecker(source, sourceFile) {
  const { fileName } = sourceFile;
  return ts.createProgram([fileName], { noResolve: true, noLib: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext }, {
    getSourceFile: (name) => (name === fileName ? sourceFile : undefined),
    fileExists: (name) => name === fileName,
    readFile: (name) => (name === fileName ? source : undefined),
    getDefaultLibFileName: () => 'lib.d.ts',
    getCurrentDirectory: () => '',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    writeFile: () => {},
  }).getTypeChecker();
}

/** A function, a table or text, or anything of the module itself: not the state of a build. */
function isCode(declaration, sourceFile) {
  if (ts.isFunctionDeclaration(declaration)) return true;
  if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) return false;
  if (declaration.parent.parent.parent === sourceFile) return true;
  let value = declaration.initializer;
  while (ts.isAsExpression(value) || ts.isSatisfiesExpression(value) || ts.isParenthesizedExpression(value)) value = value.expression;
  return ts.isArrowFunction(value) || ts.isFunctionExpression(value) || ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value)
    || ts.isStringLiteralLike(value) || ts.isTemplateExpression(value);
}

/** The marked code, what it uses of the plugin, and the modules both import. */
export function expiredPageSources(source) {
  const [start, end] = [source.indexOf(BEGIN), source.indexOf(END)];
  if (start < 0 || end < start) throw new Error(`${PLUGIN}: the code of the expired pages is not marked`);
  const sourceFile = ts.createSourceFile('plugin.ts', source, ts.ScriptTarget.ESNext, true);
  const checker = typeChecker(source, sourceFile);
  const helpers = new Map();
  const specifiers = new Set();
  const seen = new Set();
  const follow = (identifier) => {
    const symbol = ts.isShorthandPropertyAssignment(identifier.parent)
      ? checker.getShorthandAssignmentValueSymbol(identifier.parent) : checker.getSymbolAtLocation(identifier);
    const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    if (!declaration || seen.has(declaration)) return;
    seen.add(declaration);
    if (ts.isImportSpecifier(declaration) || ts.isImportClause(declaration) || ts.isNamespaceImport(declaration)) {
      specifiers.add(ts.findAncestor(declaration, ts.isImportDeclaration).moduleSpecifier.text);
    } else if ((declaration.pos < start || declaration.pos >= end) && !HELPERS_WITHOUT_TEXT.has(symbol.name) && isCode(declaration, sourceFile)) {
      helpers.set(`${symbol.name}@${helpers.size}`, plain(declaration.getText()));
      visit(declaration);
    }
  };
  const visit = (node) => {
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node)) follow(node);
    ts.forEachChild(node, visit);
  };
  const visitMarked = (node) => {
    if (node.end <= start || node.pos >= end) return;
    if (node.pos >= start && node.end <= end) visit(node);
    else ts.forEachChild(node, visitMarked);
  };
  visitMarked(sourceFile);
  return { text: plain(source.slice(start, end)), helpers, specifiers: [...specifiers] };
}

export function expiredPageCode(rootDir) {
  const { text, helpers, specifiers } = expiredPageSources(read(rootDir, PLUGIN));
  const imports = specifiers.map((specifier) => `import '${specifier}';`).join('\n');
  const entries = importedSourceModules(imports, path.resolve(rootDir, PLUGIN), rootDir)
    .map((file) => path.relative(rootDir, file).replaceAll(path.sep, '/'))
    .filter((file) => !MODULES_WITHOUT_TEXT.has(file) && !Object.hasOwn(JOBS_SEO_FINGERPRINT_INERT_MODULES, file));
  if (entries.length === 0) throw new Error(`${PLUGIN}: no module behind the expired pages`);
  return { text, helpers, modules: collectSourceModuleFiles(rootDir, entries, INERT).filter((file) => !file.endsWith('.json')) };
}

export function expiredPageCodeDigest(rootDir) {
  const { text, helpers, modules } = expiredPageCode(rootDir);
  const digest = createHash('sha256').update(text);
  for (const [name, helper] of helpers) digest.update(`\0${name}\0${helper}`);
  for (const file of modules) digest.update(`\0${file}\0${plain(read(rootDir, file))}`);
  return digest.digest('hex').slice(0, 12);
}
