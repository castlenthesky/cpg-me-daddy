#!/usr/bin/env node
// Decision NET-1: the C# grammar over the .NET corpus (bench/dotnet/corpus.tsv). For every .cs file
// under each project's repo dir (~/projects/foss/<dir>, all of it, not the subpath), it parses with
// the native addon and with the oracle (web-tree-sitter 0.27.0 over tree-sitter-c-sharp 0.25.0's npm
// wasm), compares the two trees' S-expressions, and counts the files whose tree is damaged.
//
// Usage: node bench/dotnet/parse-sweep.mjs [--root <dir>] [project...]   (build first: bun run build:native)
// Prints one JSON object: per project files, lines, damaged files, differing files and the first
// damage of up to 20 damaged files.

import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const HERE = new URL('.', import.meta.url).pathname;
const { values, positionals } = parseArgs({
  options: { root: { type: 'string', default: join(homedir(), 'projects/foss') } },
  allowPositionals: true,
});
const parse = require(join(HERE, '../../packages/parse/dist/index.js'));
const { Language, Parser } = require('web-tree-sitter');

const corpus = readFileSync(join(HERE, 'corpus.tsv'), 'utf8')
  .split('\n')
  .filter((line) => line !== '' && !line.startsWith('#'))
  .map((line) => line.split('\t'))
  .filter(([name]) => positionals.length === 0 || positionals.includes(name));

const csharp = parse.BUILTIN_LANGUAGES.find((r) => r.id === 'csharp');
const at = parse.resolveGrammarDir({
  packageName: csharp.grammar.packageName,
  dir: csharp.grammar.dir,
  resolvePackageJson: (pkg) => require.resolve(`${pkg}/package.json`),
});
if (!at.ok) throw new Error(at.message);
await Parser.init();
const oracle = new Parser();
oracle.setLanguage(await Language.load(readFileSync(join(at.dir, csharp.grammar.wasmFile))));
const native = parse.loadNativeParser({ dir: join(HERE, '../../packages/parse/native/dist') });

function csFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) csFiles(path, out);
    else if (entry.name.endsWith('.cs')) out.push(path);
  }
  return out.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The first ERROR or MISSING node of a damaged web-tree-sitter tree, as `row:column kind`. */
function firstDamage(node) {
  if (node.isError || node.isMissing)
    return `${node.startPosition.row + 1}:${node.startPosition.column} ${node.isMissing ? `MISSING ${node.type}` : 'ERROR'}`;
  for (const child of node.children) if (child.hasError) return firstDamage(child);
  return `${node.startPosition.row + 1}:${node.startPosition.column} ${node.type}`;
}

const report = {};
for (const [name, dir] of corpus) {
  const root = join(values.root, dir);
  const files = csFiles(root);
  const row = {
    files: files.length,
    lines: 0,
    damaged: 0,
    differing: 0,
    samples: [],
    differences: [],
  };
  const began = performance.now();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    row.lines += text.split('\n').length;
    const wasm = oracle.parse(text);
    const tree = native.parse('csharp', text);
    const same = tree !== undefined && tree.root.toString() === wasm.rootNode.toString();
    if (!same) {
      row.differing += 1;
      if (row.differences.length < 20) row.differences.push(file.slice(root.length + 1));
    }
    if (wasm.rootNode.hasError) {
      row.damaged += 1;
      if (row.samples.length < 20)
        row.samples.push(`${file.slice(root.length + 1)}:${firstDamage(wasm.rootNode)}`);
    }
    tree?.release();
    wasm.delete();
  }
  row.seconds = Number(((performance.now() - began) / 1000).toFixed(1));
  report[name] = row;
  console.error(`${name}: ${row.files} files, ${row.damaged} damaged, ${row.differing} differing`);
}
console.log(JSON.stringify(report, null, 2));
