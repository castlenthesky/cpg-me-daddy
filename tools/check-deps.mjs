#!/usr/bin/env node
// Dependency-direction gate. Usage: node tools/check-deps.mjs [root]
//
// The repository has two tiers (DQ-08): packages/** is core — host-free,
// portable, runs under plain node, no composition roots — and apps/* are front
// doors, each owning one composition root and one host SDK. Every rule below
// is a lesson rather than a preference, and every rule has been seen to fail
// on a planted violation (tools/check-deps.test.mjs; L-31).
//
// Module specifiers are found via TypeScript's scanner (`ts.preProcessFile`)
// and parse tree (`ts.createSourceFile`) rather than a regex, so comments and
// strings never produce false positives and comments inside syntax, template
// literals, or statements after regex literals are never missed.
//
//  1. HOST-SDK (rank-1 constraint). Nothing under packages/** may import a host
//     SDK (vscode, the MCP SDK) or touch a DOM global. The core has to run
//     under plain node, so a host import anywhere in it is a build failure,
//     not a review comment.
//
//  2. APP-TIER. Each apps/<name> may import only relative paths, node
//     builtins, @cpg/* front doors, and ITS OWN host SDK. The allowlist lives
//     here, not in the app's manifest: an exemption an app can grant itself is
//     how the invariant dies (DQ-08 rejected option c).
//
//  3. NO DEEP IMPORTS across packages. `@cpg/x/dist/contract` is how the graph
//     vocabulary ended up owned by the renderer package, with four consumers
//     reaching past its front door and a fifth violating the rule silently.
//
//  4. @cpg/model IMPORTS NOTHING. It is required from both a CommonJS host and
//     a browser/ESM webview; anything it pulls in gets pulled into whichever
//     side merely wanted the types.
//
//  5. COMPOSITION ROOTS LIVE IN apps/*. A core file that wires two or more
//     sibling packages together (other than the shared vocabulary) is a
//     composition root in disguise. packages/engine is the one package
//     allowed to know more than one sibling (L-26, L-28).
//
//  6. NO NUL BYTES IN SOURCE (see the comment at the check).
//
//  7. SEAM CONTRACTS IMPORT TYPES ONLY. Every packages/**/contract.ts may import only through
//     statement-level `import type` / `export type ... from` (decided from the parse tree) of an
//     allowlisted package (CONTRACT_IMPORTS, kept here rather than in the package for the same
//     reason as rule 2). The inline `{ type X }` form is rejected: only the statement-level form
//     is erased under every TS setting.
//     It may EXPORT types only as well (loop 13 decision 587): an exported const, let, var,
//     function, class, enum or namespace, an `export import x = N.y`, an `export default` or
//     `export =`, and an `export { x }` without `type` before the braces are values, each reported at
//     its own line. An interface, a type alias, a `declare` statement, `export {}` and
//     `export type { x }` are erased. `export { x } from` is a load, reported once, as an import. A
//     runtime export from index.ts is caught by each seam package's src/index.test.ts (Object.keys of
//     the namespace is []), not here.
//     A contract may be split by topic into contract/<topic>.ts beside it (loop 13 decision 552):
//     those files are held to the same rule, and a contract's files may also name its topics
//     (`./contract/<topic>` from contract.ts, `./<topic>` from a topic). So all that a contract
//     reaches outside itself is still the types of an allowlisted package.
//
//  8. createEngine() IS CALLED ONLY IN apps/*: a call site under packages/** is a composition root
//     outside a front door (03-architecture §2 rule 3). The definition, comment lines and test
//     files are exempt.
//
//  9. apps/cli LOADS ONLY BUILTINS, @cpg/engine AND @cpg/model AT RUNTIME (owner decision 5): any
//     other @cpg/* only through statement-level import type / export type; test files are exempt.
//
// 10. apps/vscode/src IMPORTS vscode IN FOUR FILES ONLY (controller decision 27): extension.ts
//     and the three adapters (webview-transport, source-opener, filesystem-probe). Tests and type
//     imports are covered; other directories under apps/vscode are left to rule 2.
//
// 11. web-tree-sitter IS DEV-ONLY (BMO-154 unit 2, controller decision 180d): grammars are compiled
//     into the native addon, so no non-test file under packages/** or apps/** may load
//     `web-tree-sitter` (or a subpath) at runtime. Statement-level `import type` / `export type`
//     is not a load; the inline `{ type X }` form is. Test files are exempt.
//
// 12. PROJECT REFERENCES AND DEPENDENCIES COVER EVERY @cpg USE (sprint 92a). Master's falkordb job
//     broke for two merges (sprint 89d, fixed in 3afcd91): packages/extract imported @cpg/parse while
//     its tsconfig.json did not reference ../parse. `bun run check` passed (turbo orders builds by
//     package.json), but `tsc -b packages/store` follows project references and found no @cpg/parse.
//     For every packages/<name> and apps/<name> with both a tsconfig.json and a package.json (whose
//     `name` maps @cpg/<x> to its directory), over the files that tsconfig.json itself compiles (its
//     include and exclude, read as tsc reads them: comments and trailing commas allowed):
//     - a USE of @cpg/<x> (or a subpath) is an import, `import type`, export from, `export type`
//       from, `import x = require()`, `require()`, `require.resolve()` (R1: resolving a path into a
//       package's built files needs it built first) or `import()` of a string literal, or an
//       `import('...')` type node. It is TYPE-ONLY when it is a statement-level `import type` /
//       `export type` or a type node; the inline `{ type X }` form and require.resolve are loads,
//       as rule 7 reads them. A self-use and an @cpg name that is no workspace package are ignored.
//     - [tsconfig-reference]: each used @cpg/<x> needs a `references` entry whose path is x's
//       directory (or its tsconfig.json; a trailing slash is the same path). Reported once per
//       package and name, at its first use by file path then line: `imports @cpg/x, but
//       <dir>/tsconfig.json does not reference <relative path to x's directory>`.
//     - [tsconfig-stale-reference]: a reference to a workspace package that no compiled file uses,
//       at the reference's line in tsconfig.json: `references <path as written>, but no source of
//       <dir> uses @cpg/x`. A test that uses it does not count: tsc -b never compiles it.
//     - [package-dependency]: @cpg/x must be in package.json `dependencies`, or in
//       `devDependencies` when every use of it is type-only. Reported once per package and name:
//       not listed, at its first use, `uses @cpg/x, but <dir>/package.json does not list it`; listed
//       only in devDependencies, at its first load, `loads @cpg/x at runtime, but
//       <dir>/package.json lists it only in devDependencies`.
//     Every reported path is relative to the root, with forward slashes.
//
// 13. THE GRAMMAR ORACLE IS NO RUNTIME DEPENDENCY (BMO-220, owner decision 369). Rule 11 stops a runtime
//     load of web-tree-sitter; this stops a manifest from shipping the oracle to consumers anyway. No
//     packages/<name>/package.json lists `web-tree-sitter` or `@vscode/tree-sitter-wasm` in its
//     `dependencies`: devDependencies is where the oracle belongs. Each one listed is reported at the
//     line of its key: `lists <name> in dependencies; it is dev-only (controller decision 180d)`. A
//     manifest that does not parse is skipped, as rule 12 skips it.
//
// 14. THE ENGINE PORT IS TYPES ONLY (loop 13 decision 587). packages/engine/src/port.ts and its topics,
//     port/<topic>.ts, load nothing at runtime and export no value, both read as rule 7 reads them:
//     what the engine's port promises has no code of its own. A statement-level `import type` may
//     name any module: the port's types come from many. Test files are exempt.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

// The tree under check and what it found so far: set by checkDeps for one synchronous run.
let ROOT = '';
let violations = [];
const SKIP = new Set(['node_modules', 'dist', 'out', '.git', '.vscode-test', '.debate']);
const DOM_GLOBAL = /\b(?:window|document|navigator)\s*\.|\b(?:HTMLElement|customElements)\b/;
const ENGINE_CALL = /(?<!function\s+)\bcreateEngine\s*\(/;

const HOST_SDKS = ['vscode', '@modelcontextprotocol/'];
const APP_SDKS = {
  vscode: ['vscode'],
  // zod validates MCP tool inputs: the boundary where outside data enters (CLAUDE.md). Sprint 90.
  mcp: ['@modelcontextprotocol/', 'zod'],
  cli: [],
  // Owner decision 7a (2026-11-22): the archived renderer, exact-pinned. Owner decision 8a: ws,
  // the inspector's WebSocket server (and its tests' client), exact-pinned.
  inspector: ['@cosmos.gl/graph', 'ws'],
};

// Rule 7's allowlist, per package; '*' is the default.
const CONTRACT_IMPORTS = { '*': ['@cpg/model'] };

// The files that hold types only: rule 7's (contract.ts and its topics) and rule 14's (the engine's
// port.ts and its topics). `name` is the file as the rule reports it; `topic` matches how a contract
// may name a topic, and is absent where a type may come from any module. Undefined for any other file.
function typesOnlyFile(file, isTest) {
  const name = basename(file);
  const contract = 'contract-types-only';
  if (name === 'contract.ts') return { rule: contract, name, topic: /^\.\/contract\/[\w-]+$/ };
  if (isTest || !name.endsWith('.ts')) return undefined;
  if (basename(dirname(file)) === 'contract')
    return { rule: contract, name: `contract/${name}`, topic: /^\.\/[\w-]+$/ };
  const inEngine = relative(join(ROOT, 'packages/engine/src'), file).replaceAll('\\', '/');
  return /^port(?:\/[^/]+)?\.ts$/.test(inEngine)
    ? { rule: 'port-types-only', name: inEngine }
    : undefined;
}

// Whether a top-level statement exports a value. `export { x } from` and `export import x =
// require()` are not asked here: they are loads, and `specifiers` reports them.
function exportsValue(node) {
  if (ts.isExportAssignment(node)) return true;
  if (ts.isExportDeclaration(node))
    return !node.moduleSpecifier && !node.isTypeOnly && node.exportClause.elements.length > 0;
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return false;
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
    return false;
  const has = (kind) => (node.modifiers ?? []).some((modifier) => modifier.kind === kind);
  return has(ts.SyntaxKind.ExportKeyword) && !has(ts.SyntaxKind.DeclareKeyword);
}

// The line of each statement of a file that exports a value.
function valueExports(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  return sf.statements
    .filter(exportsValue)
    .map((node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1);
}

// Rule 10's allowlist: the only files in apps/vscode/src/** that may import vscode.
const VSCODE_IMPORTERS = new Set([
  'apps/vscode/src/extension.ts',
  'apps/vscode/src/adapters/webview-transport.ts',
  'apps/vscode/src/adapters/source-opener.ts',
  'apps/vscode/src/adapters/filesystem-probe.ts',
]);

// 'x/' matches any subpath of a scope; 'x' matches x itself and x/anything.
function matches(spec, entry) {
  return entry.endsWith('/')
    ? spec.startsWith(entry)
    : spec === entry || spec.startsWith(entry + '/');
}
const isBuiltin = (spec) => spec.startsWith('node:') || builtinModules.includes(spec.split('/')[0]);

function specifiers(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const hits = new Map();

  function record(node, lit, typeOnly) {
    if (!lit || !ts.isStringLiteralLike(lit)) return;
    const key = lit.getStart(sf);
    if (!hits.has(key)) {
      hits.set(key, {
        spec: lit.text,
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        typeOnly,
      });
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      record(node, node.moduleSpecifier, node.importClause?.isTypeOnly === true);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      record(node, node.moduleSpecifier, node.isTypeOnly);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      record(node, node.moduleReference.expression, false);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      record(node, node.arguments[0], false);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(node, node.argument.literal, false);
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);

  for (const ref of ts.preProcessFile(source, true, true).importedFiles) {
    if (!hits.has(ref.pos)) {
      hits.set(ref.pos, {
        spec: ref.fileName,
        line: sf.getLineAndCharacterOfPosition(ref.pos).line + 1,
        typeOnly: false,
      });
    }
  }

  return [...hits.values()];
}

function walk(dir, skip, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir)) {
    if (skip.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, skip, acc);
    else if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(full)) acc.push(full);
  }
  return acc;
}

function flag(file, line, rule, detail) {
  violations.push(`${relative(ROOT, file)}:${String(line)}  [${rule}] ${detail}`);
}

// Rules 1-11, file by file over packages/** and apps/**.
function checkSources() {
  const files = [...walk(join(ROOT, 'packages'), SKIP), ...walk(join(ROOT, 'apps'), SKIP)];

  for (const file of files) {
    const rel = relative(ROOT, file);
    const [tier, pkg] = rel.split('/');
    const isApp = tier === 'apps';
    const isTest = /\.test(-d)?\.[cm]?[jt]sx?$/.test(file);
    const source = readFileSync(file, 'utf8');
    const siblings = new Set();

    // Rule 6: NO NUL BYTES IN SOURCE.
    //
    // Not cosmetic. Four files in the prior lineage carried 1-3 literal NUL bytes
    // each, which makes grep classify them as binary and SUPPRESS matching lines;
    // `git grep` reports "Binary file ... matches" and no line number. A verified
    // claim about one of those files was nearly recorded as unverified in this
    // repo's own history because of it. An invisible character that silently
    // breaks the project's main search tool is a hazard for every future audit.
    // Built with fromCharCode rather than written as a literal or an escape: an
    // earlier revision of this very line was authored with a REAL NUL byte inside
    // the string, which made this file itself invisible to grep. Constructing the
    // character means no editor, tool or copy-paste can reintroduce one here.
    const nul = source.indexOf(String.fromCharCode(0));
    if (nul !== -1) {
      const line = source.slice(0, nul).split('\n').length;
      flag(
        file,
        line,
        'nul-byte',
        'literal NUL byte in source; grep will treat this file as binary',
      );
    }

    if (!isApp) {
      source.split('\n').forEach((text, i) => {
        const code = text.trimStart();
        const isComment = code.startsWith('//') || code.startsWith('*') || code.startsWith('/*');
        if (isComment) return;
        if (DOM_GLOBAL.test(text)) {
          flag(
            file,
            i + 1,
            'host-sdk',
            `package "${pkg}" touches a DOM global; core must run under plain node`,
          );
        }
        // Rule 8: createEngine() IS CALLED ONLY IN apps/*.
        if (!isTest && ENGINE_CALL.test(text)) {
          flag(
            file,
            i + 1,
            'engine-call-site',
            'calls createEngine(); only a front door (apps/*) may',
          );
        }
      });
    }

    const specs = specifiers(file, source);

    // Rules 7 and 14: SEAM CONTRACTS AND THE ENGINE PORT ARE TYPES ONLY.
    const seam = isApp ? undefined : typesOnlyFile(file, isTest);
    if (seam) {
      const allowed = CONTRACT_IMPORTS[pkg] ?? CONTRACT_IMPORTS['*'];
      // A topic must be a .ts file there: that is the file tsc picks, and the one this rule reads.
      const isTopic = (spec) =>
        seam.topic.test(spec) && existsSync(join(dirname(file), `${spec}.ts`));
      for (const { spec, line: at, typeOnly } of specs) {
        if (typeOnly) {
          if (seam.topic && !allowed.includes(spec) && !isTopic(spec))
            flag(
              file,
              at,
              seam.rule,
              `${pkg} ${seam.name} imports "${spec}"; allowed: ${allowed.join(', ')}`,
            );
        } else {
          flag(
            file,
            at,
            seam.rule,
            `${pkg} ${seam.name} loads "${spec}" at runtime; only \`import type\` is allowed`,
          );
        }
      }
      for (const at of valueExports(file, source)) {
        flag(file, at, seam.rule, `${pkg} ${seam.name} exports a value; only types are allowed`);
      }
    }

    for (const { spec, line: at, typeOnly } of specs) {
      const cpg = spec.match(/^@cpg\/([^/]+)(\/.+)?$/);
      if (cpg?.[2])
        flag(
          file,
          at,
          'deep-import',
          `reach past the front door of @cpg/${cpg[1]} into "${cpg[2].slice(1)}"`,
        );
      if (cpg && cpg[1] !== 'model' && cpg[1] !== pkg) siblings.add(cpg[1]);

      if (!isTest && !typeOnly && matches(spec, 'web-tree-sitter')) {
        flag(
          file,
          at,
          'web-tree-sitter-dev-only',
          `loads "${spec}" at runtime; web-tree-sitter is dev-only (controller decision 180d)`,
        );
      }

      if (isApp) {
        const allowed =
          spec.startsWith('.') ||
          isBuiltin(spec) ||
          cpg ||
          (isTest && spec === 'vitest') ||
          (APP_SDKS[pkg] ?? []).some((entry) => matches(spec, entry));
        if (!allowed)
          flag(
            file,
            at,
            'app-tier',
            `app "${pkg}" imports "${spec}"; only builtins, @cpg/* and its own host SDK`,
          );
        if (
          pkg === 'cli' &&
          !isTest &&
          !typeOnly &&
          cpg &&
          cpg[1] !== 'engine' &&
          cpg[1] !== 'model'
        ) {
          flag(
            file,
            at,
            'cli-runtime-import',
            `apps/cli loads "${spec}" at runtime; only node builtins, @cpg/engine and @cpg/model (owner decision 5)`,
          );
        }
        if (
          rel.startsWith('apps/vscode/src/') &&
          matches(spec, 'vscode') &&
          !VSCODE_IMPORTERS.has(rel)
        ) {
          flag(
            file,
            at,
            'vscode-importer',
            `apps/vscode/src imports "${spec}"; only extension.ts and the three adapters may (controller decision 27)`,
          );
        }
        continue;
      }

      if (HOST_SDKS.some((entry) => matches(spec, entry))) {
        flag(
          file,
          at,
          'host-sdk',
          `package "${pkg}" imports ${spec}; core must run under plain node`,
        );
      }
      // The zero-deps rule is about what @cpg/model *ships*. Its own tests are
      // not shipped (tsconfig excludes them from the build), so they may import
      // a test runner.
      if (pkg === 'model' && !isTest && !spec.startsWith('.')) {
        flag(file, at, 'model-zero-deps', `@cpg/model imports "${spec}"; it must have none`);
      }
    }

    if (!isApp && pkg !== 'engine' && siblings.size >= 2) {
      flag(
        file,
        1,
        'composition-root',
        `wires ${[...siblings].map((s) => '@cpg/' + s).join(' + ')}; only packages/engine may know more than one sibling`,
      );
    }
  }
}

// Rule 12: project references and package.json dependencies cover every @cpg use.
// Not `specifiers`: that collector is shared with rules 3 and 9, which must not see require.resolve.
const isRequireCallee = (expr) =>
  expr.kind === ts.SyntaxKind.ImportKeyword ||
  (ts.isIdentifier(expr) && expr.text === 'require') ||
  (ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === 'require' &&
    expr.name.text === 'resolve');

function cpgUses(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const uses = [];

  function record(node, lit, typeOnly) {
    if (!lit || !ts.isStringLiteralLike(lit)) return;
    const m = /^@cpg\/([^/]+)(?:\/|$)/.exec(lit.text);
    if (!m) return;
    uses.push({
      name: `@cpg/${m[1]}`,
      line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      typeOnly,
    });
  }

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      record(node, node.moduleSpecifier, node.importClause?.isTypeOnly === true);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      record(node, node.moduleSpecifier, node.isTypeOnly);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      record(node, node.moduleReference.expression, false);
    } else if (ts.isCallExpression(node) && isRequireCallee(node.expression)) {
      record(node, node.arguments[0], false);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(node, node.argument.literal, true);
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return uses;
}

const byPathThenLine = (a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : a.line - b.line);

function checkProjectReferences() {
  const projects = [];
  const workspace = new Map();
  for (const tier of ['packages', 'apps']) {
    const tierDir = join(ROOT, tier);
    if (!existsSync(tierDir)) continue;
    for (const entry of readdirSync(tierDir)) {
      const dir = join(tierDir, entry);
      const tsconfigPath = join(dir, 'tsconfig.json');
      const pkgPath = join(dir, 'package.json');
      if (!existsSync(tsconfigPath) || !existsSync(pkgPath)) continue;
      let pkg;
      try {
        pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      } catch {
        continue;
      }
      if (typeof pkg.name === 'string') workspace.set(pkg.name, dir);
      projects.push({ dir, tsconfigPath, pkgPath, pkg });
    }
  }

  for (const { dir, tsconfigPath, pkgPath, pkg } of projects) {
    const text = readFileSync(tsconfigPath, 'utf8');
    const { config } = ts.readConfigFile(tsconfigPath, (f) => ts.sys.readFile(f));
    if (!config) continue;
    const parsed = ts.parseJsonConfigFileContent(config, ts.sys, dir, undefined, tsconfigPath);

    const uses = [];
    for (const file of parsed.fileNames) {
      if (!/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(file)) continue;
      const rel = relative(ROOT, file).split('\\').join('/');
      for (const use of cpgUses(file, readFileSync(file, 'utf8'))) {
        const target = workspace.get(use.name);
        if (target === undefined || target === dir) continue;
        uses.push({ ...use, rel, file, target });
      }
    }
    uses.sort(byPathThenLine);

    const refs = [];
    for (const ref of Array.isArray(config.references) ? config.references : []) {
      if (typeof ref?.path !== 'string') continue;
      let target = resolve(dir, ref.path);
      if (ref.path.endsWith('.json')) target = resolve(target, '..');
      const at = text.indexOf(JSON.stringify(ref.path));
      const line = at === -1 ? 1 : text.slice(0, at).split('\n').length;
      refs.push({ raw: ref.path, target, line });
    }

    const usedDirs = new Set(uses.map((u) => u.target));
    const reported = new Set();
    for (const use of uses) {
      if (reported.has(use.name)) continue;
      reported.add(use.name);
      if (!refs.some((r) => r.target === use.target)) {
        const to = relative(dir, use.target).split('\\').join('/');
        flag(
          use.file,
          use.line,
          'tsconfig-reference',
          `imports ${use.name}, but ${relative(ROOT, tsconfigPath).split('\\').join('/')} does not reference ${to}`,
        );
      }
    }

    const names = new Set(workspace.keys());
    for (const ref of refs) {
      const name = [...names].find((n) => workspace.get(n) === ref.target);
      if (name === undefined || ref.target === dir || usedDirs.has(ref.target)) continue;
      flag(
        tsconfigPath,
        ref.line,
        'tsconfig-stale-reference',
        `references ${ref.raw}, but no source of ${relative(ROOT, dir).split('\\').join('/')} uses ${name}`,
      );
    }

    const pkgRel = relative(ROOT, pkgPath).split('\\').join('/');
    const deps = pkg.dependencies ?? {};
    const devDeps = pkg.devDependencies ?? {};
    for (const name of new Set(uses.map((u) => u.name))) {
      const mine = uses.filter((u) => u.name === name);
      if (name in deps) continue;
      if (!(name in devDeps)) {
        flag(
          mine[0].file,
          mine[0].line,
          'package-dependency',
          `uses ${name}, but ${pkgRel} does not list it`,
        );
        continue;
      }
      const load = mine.find((u) => !u.typeOnly);
      if (load) {
        flag(
          load.file,
          load.line,
          'package-dependency',
          `loads ${name} at runtime, but ${pkgRel} lists it only in devDependencies`,
        );
      }
    }
  }
}

// Rule 13: THE GRAMMAR ORACLE IS NO RUNTIME DEPENDENCY.
const ORACLE_PACKAGES = new Set(['web-tree-sitter', '@vscode/tree-sitter-wasm']);

function checkOracleDependencies() {
  const dir = join(ROOT, 'packages');
  for (const entry of existsSync(dir) ? readdirSync(dir) : []) {
    const pkgPath = join(dir, entry, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const text = readFileSync(pkgPath, 'utf8');
    try {
      JSON.parse(text);
    } catch {
      continue;
    }
    const sf = ts.parseJsonText(pkgPath, text);
    const root = sf.statements[0]?.expression;
    if (!root || !ts.isObjectLiteralExpression(root)) continue;
    for (const section of root.properties) {
      if (
        !ts.isPropertyAssignment(section) ||
        !ts.isStringLiteral(section.name) ||
        section.name.text !== 'dependencies' ||
        !ts.isObjectLiteralExpression(section.initializer)
      )
        continue;
      for (const dep of section.initializer.properties) {
        if (!ts.isPropertyAssignment(dep) || !ts.isStringLiteral(dep.name)) continue;
        if (!ORACLE_PACKAGES.has(dep.name.text)) continue;
        flag(
          pkgPath,
          sf.getLineAndCharacterOfPosition(dep.getStart(sf)).line + 1,
          'dev-only-dependency',
          `lists ${dep.name.text} in dependencies; it is dev-only (controller decision 180d)`,
        );
      }
    }
  }
}

// Built output is skipped above, which is how a stale dist/__probe_types.js
// carrying a real `require("vscode")` sat in packages/model undetected: tsc -b
// never deletes outputs whose source is gone. Scanning dist for the import
// (not the bare word: model's .d.ts mentions vscode in a doc comment) is
// cheaper than cleaning before every compile, which would cost incrementality.
function checkStaleDist() {
  const pkgsDir = join(ROOT, 'packages');
  for (const pkg of existsSync(pkgsDir) ? readdirSync(pkgsDir) : []) {
    for (const file of walk(join(pkgsDir, pkg, 'dist'), new Set())) {
      for (const { spec, line } of specifiers(file, readFileSync(file, 'utf8'))) {
        if (HOST_SDKS.some((entry) => matches(spec, entry))) {
          flag(
            file,
            line,
            'host-sdk',
            `built output of "${pkg}" requires ${spec}; delete the stale dist`,
          );
        }
      }
    }
  }
}

/**
 * Runs every rule on the tree at `root` (an absolute path) and returns one line per violation, in
 * the order the rules run: `<path relative to root>:<line>  [<rule>] <detail>`. Prints nothing.
 * @param {string} root
 * @returns {string[]}
 */
export function checkDeps(root) {
  ROOT = root;
  violations = [];
  checkSources();
  checkProjectReferences();
  checkOracleDependencies();
  checkStaleDist();
  return violations;
}

/**
 * What the CLI prints for `found` and exits with: `check-deps: ok` (status 0, stdout), or the count
 * and each violation indented by two spaces (status 1, stderr). `text` ends in a newline.
 * @param {string[]} found
 * @returns {{ status: 0 | 1, text: string }}
 */
export function report(found) {
  if (!found.length) return { status: 0, text: 'check-deps: ok\n' };
  const lines = found.map((v) => `  ${v}\n`).join('');
  return { status: 1, text: `check-deps: ${String(found.length)} violation(s)\n\n${lines}` };
}

// Run as a script, not imported: check the root argument, else the repository this file is in.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.argv[2]
    ? resolve(process.argv[2])
    : fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
  const { status, text } = report(checkDeps(root));
  (status ? process.stderr : process.stdout).write(text);
  process.exitCode = status;
}
