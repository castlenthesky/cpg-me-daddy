// PythonPathResolver over real parsed files (controller decision 125: real-parsed-file resolve tests
// live in packages/engine). Expected values: each Python rung's [resolution] section (fixtures/ladder,
// hand-written from the source), and for the package workspace below, python-path.ts's rules applied
// by hand to the source text; never captured from running cpg.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { EdgeElement, ExtractedFile, ExtractedFileSet } from '@cpg/extract';
import { createExtractor, sealExtractedFiles } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import {
  applyResolutions,
  ChainResolver,
  createDefinitionLookup,
  NullResolver,
  PythonPathResolver,
  type Resolver,
} from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { createCodeTier } from './code-tier';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

async function extractAll(files: ReadonlyMap<string, string>): Promise<ExtractedFileSet> {
  const registry = createLanguageRegistry();
  for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
  registry.freeze();
  const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });
  const out: ExtractedFile[] = [];
  for (const [path, text] of files) {
    const bytes = new TextEncoder().encode(text);
    const at = path.lastIndexOf('/');
    const walked = {
      path: wp(path),
      parent: wp(at === -1 ? '.' : path.slice(0, at)),
      language: 'python',
      sizeBytes: bytes.byteLength,
      revision_id: createHash('sha256').update(bytes).digest('hex'),
    };
    const result = await tier.run(walked, bytes);
    if (result.kind !== 'extracted') throw new Error(`${path}: ${result.code} ${result.message}`);
    out.push(result.file);
  }
  const sealed = sealExtractedFiles(out);
  if (sealed.kind !== 'ok') throw new Error('seal failed');
  return sealed.set;
}

/** Every file of the set through one resolver, in set order: the batches applyResolutions takes. */
async function resolveAll(set: ExtractedFileSet, resolver: Resolver) {
  await resolver.open({ rootPath: '/ws', definitions: createDefinitionLookup(set) });
  const batches = [];
  for (const [path, file] of set.files) batches.push(await resolver.resolve(path, file.refSites));
  return batches;
}

const lineOf = (e: EdgeElement) =>
  `${e.type} ${e.from.key} -> ${e.to.key} status=${String(e.properties['status'])}`;

const sortedLines = (edges: readonly EdgeElement[]) =>
  [
    ...new Set(edges.filter((e) => e.type === 'CALLS' || e.type === 'IMPORTS').map(lineOf)),
  ].toSorted();

/**
 * [resolution] lines: applyResolutions' edges alone (what python-path answered), and those together
 * with the extractor's own CALLS (the graph's whole resolution section).
 */
async function resolutionLines(files: ReadonlyMap<string, string>) {
  const set = await extractAll(files);
  const chain = new ChainResolver([new PythonPathResolver(), new NullResolver()]);
  const { edges } = applyResolutions(set, await resolveAll(set, chain));
  const extracted = [...set.files.values()].flatMap((f) => f.edges);
  return { applied: sortedLines(edges), graph: sortedLines([...extracted, ...edges]) };
}

// ── The ladder ──

const LADDER = join(__dirname, '../../../fixtures/ladder');

function pyFiles(dir: string, root = dir): [string, string][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e): [string, string][] => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return pyFiles(full, root);
    return e.name.endsWith('.py') ? [[relative(root, full), readFileSync(full, 'utf8')]] : [];
  });
}

function ladderResolution(rung: string): string[] {
  const lines: string[] = [];
  let inSection = false;
  for (const raw of readFileSync(join(LADDER, rung, 'expected.cpg'), 'utf8').split('\n')) {
    const text = raw.replace(/(^|\s)#.*$/, '').trim();
    if (text === '') continue;
    if (/^\[\w+\]$/.test(text)) inSection = text === '[resolution]';
    else if (inSection) lines.push(text.split(/\s+/).join(' '));
  }
  return lines.toSorted();
}

/** Lines the ladder states that need the receiver's type: a language server's (U8), not python-path's. */
const NEEDS_U8 = new Set([
  'CALLS file:main.py:CALL:main:1 -> `main.py`/Greeter#greet(). status=resolved',
]);

const PY_RUNGS = readdirSync(LADDER, { withFileTypes: true })
  .filter((e) => e.isDirectory() && pyFiles(join(LADDER, e.name, 'ws')).length > 0)
  .map((e) => e.name)
  .toSorted();

describe('chain(python-path > null) writes each Python rung [resolution] section', () => {
  it('finds the nine Python rungs', () => {
    expect(PY_RUNGS).toEqual([
      '01-empty-module',
      '02-one-function',
      '03-params',
      '04-local-call',
      '05-class',
      '06-import',
      '07-package',
      '08-receiver-call',
      '09-syntax-error',
    ]);
  });

  it.each(PY_RUNGS)('%s', async (rung) => {
    const files = new Map(pyFiles(join(LADDER, rung, 'ws')));
    const expected = ladderResolution(rung).filter((l) => !NEEDS_U8.has(l));
    const { applied, graph } = await resolutionLines(files);
    expect([applied, graph]).toEqual([expected, expected]);
  });
});

// ── A package workspace: relative and absolute imports, a re-export, a submodule, src/, builtins ──

const PKG = new Map([
  ['app/__init__.py', 'from .core import Engine\nVERSION = 1\n'],
  ['app/core.py', 'class Engine:\n    pass\n\n\ndef build():\n    return Engine()\n'],
  [
    'app/cli.py',
    [
      'from . import core',
      'from .core import build, missing',
      'from app import Engine, VERSION',
      'from .. import top',
      'import os',
      'import app.core as ac',
      'from json import *',
      '',
      '',
      'def main():',
      '    build()',
      '    print(len([]))',
      '    core.build()',
      '    unknown()',
      '    Engine()',
      '',
    ].join('\n'),
  ],
  ['app/use_src.py', 'from helpers import assist\n\nassist()\n'],
  ['src/helpers.py', 'def assist():\n    pass\n'],
]);

describe('PythonPathResolver on a parsed package workspace', () => {
  it('answers every site of every file as python-path.ts says', async () => {
    const set = await extractAll(PKG);
    const batches = await resolveAll(set, new PythonPathResolver());
    const got = batches.flatMap((b) =>
      b.resolutions.map((r) => {
        const site = set.files.get(b.diagnostics.filePath)?.refSites.find((s) => s.id === r.refId);
        const what = `${b.diagnostics.filePath} ${site?.kind ?? '?'} ${site?.nameParts.join('.') ?? '?'}`;
        return `${what}: ${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${String(r.confidence)}`;
      }),
    );
    expect(got.toSorted()).toEqual(
      [
        'app/__init__.py import Engine: resolved - `app/core.py`/Engine# 0.6',
        'app/core.py call Engine: resolved - `app/core.py`/Engine# 0.9',
        'app/cli.py import core: unresolved module-binding - 0',
        'app/cli.py import build: resolved - `app/core.py`/build(). 0.6',
        'app/cli.py import missing: unresolved name-not-exported - 0',
        'app/cli.py import Engine: unresolved name-not-exported - 0',
        'app/cli.py import VERSION: resolved - `app/__init__.py`/VERSION. 0.6',
        'app/cli.py import top: unresolved module-not-found - 0',
        'app/cli.py import os: unresolved module-not-found - 0',
        'app/cli.py import app.core: unresolved module-binding - 0',
        'app/cli.py import *: unresolved wildcard - 0',
        'app/cli.py call build: resolved - `app/core.py`/build(). 0.8',
        'app/cli.py call print: external builtin site:python-stdlib`print(). 1',
        'app/cli.py call len: external builtin site:python-stdlib`len(). 1',
        'app/cli.py call core.build: unresolved receiver-unknown - 0',
        'app/cli.py receiver core: unresolved receiver-unknown - 0',
        'app/cli.py receiver-type core: unresolved receiver-unknown - 0',
        'app/cli.py call unknown: unresolved no-definition - 0',
        'app/cli.py call Engine: unresolved no-definition - 0',
        'app/use_src.py import assist: resolved - `src/helpers.py`/assist(). 0.6',
        'app/use_src.py call assist: resolved - `src/helpers.py`/assist(). 0.8',
      ].toSorted(),
    );
  });

  it('chain(python-path > null) and applyResolutions: the cross-file edges', async () => {
    const { applied, graph } = await resolutionLines(PKG);
    expect(graph).toEqual(applied);
    expect(applied).toEqual(
      [
        'CALLS file:app/cli.py:CALL:main:0 -> `app/core.py`/build(). status=resolved',
        'CALLS file:app/cli.py:CALL:main:1 -> site:python-stdlib`print(). status=external',
        'CALLS file:app/cli.py:CALL:main:2 -> site:python-stdlib`len(). status=external',
        'CALLS file:app/core.py:CALL:build:0 -> `app/core.py`/Engine# status=resolved',
        'CALLS file:app/use_src.py:CALL:$root:0 -> `src/helpers.py`/assist(). status=resolved',
        'IMPORTS file:app/__init__.py:IMPORT:$root:0 -> `app/core.py`/Engine# status=resolved',
        'IMPORTS file:app/cli.py:IMPORT:$root:1 -> `app/core.py`/build(). status=resolved',
        'IMPORTS file:app/cli.py:IMPORT:$root:2 -> `app/__init__.py`/VERSION. status=resolved',
        'IMPORTS file:app/use_src.py:IMPORT:$root:0 -> `src/helpers.py`/assist(). status=resolved',
      ].toSorted(),
    );
  });
});
