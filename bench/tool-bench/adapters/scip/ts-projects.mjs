#!/usr/bin/env node
// Prints the TypeScript projects scip-typescript should index, one per line, writing any generated
// tsconfig under <raw>/tsconfigs (never into the workspace).
//
// - Every tsconfig.json in the workspace (outside node_modules/.git/dist) is a project, deepest
//   first, so each file is indexed under its own package's compiler options.
// - Workspaces have no node_modules, so `@scope/pkg` imports between workspace packages cannot
//   resolve. When the root package.json declares workspaces, each project gets a wrapper tsconfig
//   that extends it and adds `paths` from each workspace package's name to its source entry
//   (what `bun install` would symlink). The wrapper lists the original project's files verbatim.
// - No tsconfig at all: one generated config that includes the whole workspace (the equivalent of
//   scip-typescript --infer-tsconfig, without writing tsconfig.json into the workspace).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';

const [ws, raw, tools] = process.argv.slice(2);
const ts = createRequire(join(tools, 'node_modules/@sourcegraph/scip-typescript/package.json'))(
  'typescript',
);
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out']);
const outDir = join(raw, 'tsconfigs');
mkdirSync(outDir, { recursive: true });

const found = [];
(function walk(d, depth) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory() && !SKIP.has(e.name) && !e.name.startsWith('.'))
      walk(join(d, e.name), depth + 1);
    else if (e.isFile() && e.name === 'tsconfig.json') found.push({ path: join(d, e.name), depth });
  }
})(ws, 0);
found.sort((a, b) => b.depth - a.depth || a.path.localeCompare(b.path));

if (found.length === 0) {
  const p = join(outDir, 'tsconfig.json');
  writeFileSync(
    p,
    JSON.stringify({
      compilerOptions: { allowJs: true, noEmit: true },
      include: [join(ws, '**/*')],
      exclude: [join(ws, '**/node_modules'), join(ws, '**/dist')],
    }),
  );
  console.log(p);
  process.exit(0);
}

// A tsconfig whose `extends` points outside the scoped workspace (mastra packages/core extends
// ../../tsconfig.node.json) makes tsc fail before indexing anything. Such a project gets a copy
// without the dangling extends, its include/exclude/files made absolute. Its own compilerOptions
// are kept; nothing is written into the workspace.
for (const [i, f] of found.entries()) {
  const cfg = ts.readConfigFile(f.path, ts.sys.readFile).config;
  const ext = typeof cfg?.extends === 'string' ? cfg.extends : null;
  if (!ext || (!ext.startsWith('.') && !ext.startsWith('/'))) continue;
  const target = resolve(dirname(f.path), ext.endsWith('.json') ? ext : `${ext}.json`);
  if (existsSync(target)) continue;
  process.stderr.write(`dangling extends in ${f.path}: ${ext} (outside the workspace); dropped\n`);
  const abs = (xs) => xs?.map((x) => resolve(dirname(f.path), x));
  const copy = {
    ...cfg,
    compilerOptions: {
      allowJs: true,
      module: 'preserve',
      moduleResolution: 'bundler',
      target: 'es2022',
      ...cfg.compilerOptions,
    },
    include: abs(cfg.include),
    exclude: abs(cfg.exclude),
    files: abs(cfg.files),
  };
  delete copy.extends;
  for (const k of ['include', 'exclude', 'files']) if (copy[k] === undefined) delete copy[k];
  if (!copy.include && !copy.files) copy.include = [join(dirname(f.path), '**/*')];
  const p = join(
    outDir,
    `noext-${i}-${relative(ws, dirname(f.path)).replaceAll('/', '_') || 'root'}.json`,
  );
  writeFileSync(p, JSON.stringify(copy, null, 1));
  f.path = p;
}

const wsPaths = workspacePaths();
if (Object.keys(wsPaths).length === 0) {
  for (const f of found) console.log(f.path);
  process.exit(0);
}
process.stderr.write(`workspace path mappings: ${JSON.stringify(wsPaths)}\n`);
found.forEach((f, i) => {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    f.path,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => {},
    },
  );
  if (!parsed || parsed.fileNames.length === 0) return;
  const base = parsed.options.pathsBasePath ?? dirname(f.path);
  const paths = {};
  for (const [k, v] of Object.entries(parsed.options.paths ?? {}))
    paths[k] = v.map((t) => resolve(base, t));
  for (const [k, v] of Object.entries(wsPaths)) paths[k] ??= v;
  const p = join(
    outDir,
    `${i}-${relative(ws, dirname(f.path)).replaceAll('/', '_') || 'root'}.json`,
  );
  writeFileSync(
    p,
    JSON.stringify(
      { extends: f.path, compilerOptions: { paths }, files: parsed.fileNames },
      null,
      1,
    ),
  );
  console.log(p);
});

function workspacePaths() {
  const pj = readJson(join(ws, 'package.json'));
  const globs = Array.isArray(pj?.workspaces) ? pj.workspaces : (pj?.workspaces?.packages ?? []);
  const out = {};
  for (const g of globs) {
    const dirs = g.endsWith('/*')
      ? safeList(join(ws, g.slice(0, -2))).map((n) => join(ws, g.slice(0, -2), n))
      : [join(ws, g)];
    for (const dir of dirs) {
      const p = readJson(join(dir, 'package.json'));
      if (!p?.name) continue;
      const entries = exportEntries(p);
      for (const [sub, target] of entries) {
        const src = sourceFor(dir, target);
        if (src) out[sub === '.' ? p.name : `${p.name}/${sub.replace(/^\.\//, '')}`] = [src];
      }
      if (!out[p.name]) {
        const idx = ['src/index.ts', 'src/index.tsx', 'index.ts']
          .map((f) => join(dir, f))
          .find(existsSync);
        if (idx) out[p.name] = [idx];
      }
      out[`${p.name}/*`] ??= [join(dir, '*')];
    }
  }
  return out;
}

function exportEntries(p) {
  const pick = (v) =>
    typeof v === 'string'
      ? v
      : v && typeof v === 'object'
        ? pick(v.types ?? v.import ?? v.default ?? v.require ?? Object.values(v)[0])
        : undefined;
  const ex = p.exports;
  if (typeof ex === 'string') return [['.', ex]];
  if (ex && typeof ex === 'object') {
    const keys = Object.keys(ex);
    if (keys.every((k) => k.startsWith('.')))
      return keys
        .filter((k) => !k.includes('*'))
        .map((k) => [k, pick(ex[k])])
        .filter((e) => e[1]);
    return [['.', pick(ex)]].filter((e) => e[1]);
  }
  return [p.types, p.typings, p.module, p.main]
    .filter(Boolean)
    .slice(0, 1)
    .map((m) => ['.', m]);
}

// A package entry as source: the file itself if it is TS, else its dist->src twin if one exists.
function sourceFor(dir, target) {
  const abs = resolve(dir, target);
  if (/\.(ts|tsx|mts|cts)$/.test(abs) && !abs.endsWith('.d.ts') && existsSync(abs)) return abs;
  const stem = abs.replace(/\.d\.ts$|\.(m|c)?js$/, '').replace(/\/(dist|build|lib)\//, '/src/');
  return ['.ts', '.tsx', '/index.ts'].map((e) => stem + e).find(existsSync);
}

function readJson(f) {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return undefined;
  }
}

function safeList(d) {
  try {
    return readdirSync(d).filter((n) => statSync(join(d, n)).isDirectory());
  } catch {
    return [];
  }
}
