// BMO-227 (owner decision 375): production code holds one definition of `isRecord`, in
// `packages/model/src/read.ts`, and every former production copy imports it as a value from
// `@cpg/model`. Test-file copies are out of scope.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_EXT = /\.(?:[cm]?ts|tsx|m?js)$/;
const SKIP_DIRS = new Set(['test', 'node_modules', 'dist']);

const FORMER_COPIES = [
  'packages/engine/src/build-stamp.ts',
  'packages/sink/src/file-writes.ts',
  'packages/store/src/falkor/falkor-store.ts',
  'packages/store/src/falkor/reply-cap.ts',
  'apps/cli/src/inspector-process.ts',
  'apps/cli/src/live.ts',
  'apps/inspector/src/messages.ts',
  // basedpyright.ts's body moved to the shared checker link (U9.1.2, decision 546).
  'packages/resolve/src/lsp/link.ts',
  'packages/resolve/src/lsp/connection.ts',
  'packages/resolve/src/lsp/server.ts',
];

/** Recursively collects production source files under `dir`, skipping test files and excluded dirs. */
function walkProductionFiles(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walkProductionFiles(full, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!SOURCE_EXT.test(entry.name)) continue;
    if (entry.name.includes('.test.') || entry.name.endsWith('.test-d.ts')) continue;
    out.push(relative(REPO, full).split(sep).join('/'));
  }
}

/** All production source files under packages/<pkg>/src and apps/<app>/src, sorted. */
function productionSourceFiles() {
  const out = [];
  for (const root of ['packages', 'apps']) {
    const parent = join(REPO, root);
    if (!existsSync(parent)) continue;
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const src = join(parent, entry.name, 'src');
      if (existsSync(src)) walkProductionFiles(src, out);
    }
  }
  return out.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function parseFile(relPath) {
  const text = readFileSync(join(REPO, relPath), 'utf8');
  return ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, false);
}

function bindsIsRecord(name) {
  if (ts.isIdentifier(name)) return name.text === 'isRecord';
  if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    return name.elements.some((el) => ts.isBindingElement(el) && bindsIsRecord(el.name));
  }
  return false;
}

/** Counts function or variable declarations named `isRecord` anywhere in `sourceFile`. */
function countIsRecordDeclarations(sourceFile) {
  let count = 0;
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'isRecord') {
      count += 1;
    } else if (ts.isVariableDeclaration(node) && bindsIsRecord(node.name)) {
      count += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return count;
}

/** Whether `sourceFile` has a value import `import { ..., isRecord, ... } from '@cpg/model'`. */
function hasValueImportOfIsRecord(sourceFile) {
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    if (!ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== '@cpg/model') {
      continue;
    }
    const clause = stmt.importClause;
    if (clause === undefined || clause.isTypeOnly) continue;
    const bindings = clause.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) {
      if (el.isTypeOnly) continue;
      const imported = el.propertyName?.text ?? el.name.text;
      if (imported === 'isRecord') return true;
    }
  }
  return false;
}

describe('BMO-227: one production definition of isRecord', () => {
  it('declares isRecord only once across production source files, in packages/model/src/read.ts', () => {
    const declarations = [];
    for (const relPath of productionSourceFiles()) {
      const count = countIsRecordDeclarations(parseFile(relPath));
      for (let i = 0; i < count; i += 1) declarations.push(relPath);
    }
    expect(declarations).toEqual(['packages/model/src/read.ts']);
    // It parses every production source file, so its time grows with the repo: 5.5 s on CI's
    // check job against vitest's 5 s default (loop 13 decision 610).
  }, 20_000);

  it('switches all ten former production copies to a value import from @cpg/model with no local declaration', () => {
    const problems = [];
    for (const relPath of FORMER_COPIES) {
      const sf = parseFile(relPath);
      if (!hasValueImportOfIsRecord(sf)) {
        problems.push(`${relPath}: missing value import of isRecord from '@cpg/model'`);
      }
      if (countIsRecordDeclarations(sf) > 0) {
        problems.push(`${relPath}: declares a local isRecord`);
      }
    }
    expect(problems).toEqual([]);
  });
});
