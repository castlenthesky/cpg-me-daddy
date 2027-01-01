// PythonPathResolver over real parsed files (controller decision 125: real-parsed-file resolve tests
// live in packages/engine). Expected values: each Python rung's [resolution] section (fixtures/ladder,
// hand-written from the source), and for the workspaces below, python-path.ts's rules and controller
// decisions 126 (bases), 127 (null never replaces an inspected reason), 129 (per-scope imports), 130
// (re-exports), 132 (builtin type bases), 133 (class-level imports), 134 (wildcard re-exports) and
// 147/150 (an attribute of an expression and a locally bound name are never a bare-name answer;
// a locally bound name gets no I11 CALLS) applied by hand to the source text; never captured from
// running cpg.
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

/** A [resolution] line: CALLS and IMPORTS carry `status`, INHERITS_FROM `relation` (schema 04). */
const lineOf = (e: EdgeElement) => {
  const key = e.type === 'INHERITS_FROM' ? 'relation' : 'status';
  return `${e.type} ${e.from.key} -> ${e.to.key} ${key}=${String(e.properties[key])}`;
};

const RESOLUTION_EDGES: ReadonlySet<string> = new Set(['CALLS', 'IMPORTS', 'INHERITS_FROM']);

const sortedLines = (edges: readonly EdgeElement[]) =>
  [...new Set(edges.filter((e) => RESOLUTION_EDGES.has(e.type)).map(lineOf))].toSorted();

/**
 * [resolution] lines: applyResolutions' edges alone (what python-path answered), and those together
 * with the extractor's own CALLS (the graph's whole resolution section).
 */
async function resolutionLines(files: ReadonlyMap<string, string>) {
  const set = await extractAll(files);
  const chain = new ChainResolver([new PythonPathResolver(), new NullResolver()]);
  const { edges, report } = applyResolutions(set, await resolveAll(set, chain));
  const extracted = [...set.files.values()].flatMap((f) => f.edges);
  return { applied: sortedLines(edges), graph: sortedLines([...extracted, ...edges]), report };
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

const PY_RUNGS = readdirSync(LADDER, { withFileTypes: true })
  .filter((e) => e.isDirectory() && pyFiles(join(LADDER, e.name, 'ws')).length > 0)
  .map((e) => e.name)
  .toSorted();

describe('chain(python-path > null) writes each Python rung [resolution] section', () => {
  it('finds the eleven Python rungs', () => {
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
      '13-inherits',
      '14-control-flow',
    ]);
  });

  it.each(PY_RUNGS)('%s', async (rung) => {
    const files = new Map(pyFiles(join(LADDER, rung, 'ws')));
    // BMO-204: LOADS lines are the resolve pass's (Resolver.loads), which this pipeline does not ask.
    const expected = ladderResolution(rung).filter((l) => !l.startsWith('LOADS '));
    const { applied, graph } = await resolutionLines(files);
    expect([applied, graph]).toEqual([expected, expected]);
  });
});

// ── A package workspace: relative and absolute imports, a re-export (decision 130), a submodule,
// src/, builtins ──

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
        // Sprint 93a (decision 303): a module found is resolved to its own SYMBOL.
        'app/cli.py import core: resolved - `app/core.py`/ 0.6',
        'app/cli.py import build: resolved - `app/core.py`/build(). 0.6',
        'app/cli.py import missing: unresolved name-not-exported - 0',
        'app/cli.py import Engine: resolved - `app/core.py`/Engine# 0.6',
        'app/cli.py import VERSION: resolved - `app/__init__.py`/VERSION. 0.6',
        'app/cli.py import top: unresolved module-not-found - 0',
        'app/cli.py import os: unresolved module-not-found - 0',
        'app/cli.py import app.core: resolved - `app/core.py`/ 0.6',
        'app/cli.py import *: unresolved wildcard - 0',
        // `from json import *` below its import may bind the name again: what is imported is one of two.
        'app/cli.py call build: ambiguous - `app/core.py`/build(). 0.5',
        // Decision 347e: `from json import *` may bind print and len (json is not in the workspace,
        // so its exports are unknown): CPython may never reach the builtins, so no builtin answer.
        'app/cli.py call print: unresolved wildcard - 0',
        'app/cli.py call len: unresolved wildcard - 0',
        'app/cli.py call core.build: unresolved receiver-unknown - 0',
        'app/cli.py receiver core: unresolved receiver-unknown - 0',
        'app/cli.py receiver-type core: unresolved receiver-unknown - 0',
        // Loop 13 decision 596: `core` read as a value is answered as `core()` is: a module is no function.
        'app/cli.py reference core: unresolved no-definition - 0',
        'app/cli.py call unknown: unresolved no-definition - 0',
        'app/cli.py call Engine: ambiguous - `app/core.py`/Engine# 0.5',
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
        'CALLS file:app/cli.py:CALL:main:0 -> `app/core.py`/build(). status=ambiguous',
        'CALLS file:app/cli.py:CALL:main:5 -> `app/core.py`/Engine# status=ambiguous',
        'CALLS file:app/core.py:CALL:build:0 -> `app/core.py`/Engine# status=resolved',
        'CALLS file:app/use_src.py:CALL:$root:0 -> `src/helpers.py`/assist(). status=resolved',
        'IMPORTS file:app/__init__.py:IMPORT:$root:0 -> `app/core.py`/Engine# status=resolved',
        // Sprint 93a (decision 303): `from . import core` and `import app.core as ac` name app/core.py.
        'IMPORTS file:app/cli.py:IMPORT:$root:0 -> `app/core.py`/ status=resolved',
        'IMPORTS file:app/cli.py:IMPORT:$root:5 -> `app/core.py`/ status=resolved',
        'IMPORTS file:app/cli.py:IMPORT:$root:1 -> `app/core.py`/build(). status=resolved',
        'IMPORTS file:app/cli.py:IMPORT:$root:2 -> `app/__init__.py`/VERSION. status=resolved',
        'IMPORTS file:app/cli.py:IMPORT:$root:2 -> `app/core.py`/Engine# status=resolved',
        'IMPORTS file:app/use_src.py:IMPORT:$root:0 -> `src/helpers.py`/assist(). status=resolved',
      ].toSorted(),
    );
  });
});

// ── Bases (decision 126), per-scope imports (129) and a re-exported base (130), parsed ──

const BASES = new Map([
  ['lib.py', 'class Base:\n    pass\n\n\ndef helper():\n    pass\n'],
  ['shapes/__init__.py', 'from .impl import Shape\n'],
  ['shapes/impl.py', 'class Shape:\n    pass\n'],
  [
    'app.py',
    [
      'import abc',
      'from lib import Base',
      'from shapes import Shape',
      '',
      '',
      'class A(Base, metaclass=abc.ABCMeta):',
      '    pass',
      '',
      '',
      'class B(Shape, abc.ABC):',
      '    class Inner(A):',
      '        pass',
      '',
      '',
      'class C(A):',
      '    pass',
      '',
      '',
      'def f():',
      '    from lib import helper',
      '    helper()',
      '',
      '',
      'def g():',
      '    helper()',
      '',
    ].join('\n'),
  ],
]);

describe('bases, scopes and re-exports on a parsed workspace (decisions 126, 127, 129, 130)', () => {
  it('python-path answers every site of every file, by its node and scope', async () => {
    const set = await extractAll(BASES);
    const batches = await resolveAll(set, new PythonPathResolver());
    const got = batches.flatMap((b) =>
      b.resolutions.map((r) => {
        const site = set.files.get(b.diagnostics.filePath)?.refSites.find((s) => s.id === r.refId);
        const what = `${site?.nodeId ?? '?'} ${site?.kind ?? '?'} ${site?.scope ?? '?'} ${site?.nameParts.join('.') ?? '?'}`;
        return `${what}: ${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${String(r.confidence)}`;
      }),
    );
    const F = 'file:app.py:METHOD:f';
    const G = 'file:app.py:METHOD:g';
    expect(got.toSorted()).toEqual(
      [
        'file:shapes/__init__.py:IMPORT:$root:0 import $root Shape: resolved - `shapes/impl.py`/Shape# 0.6',
        'file:app.py:IMPORT:$root:0 import $root abc: unresolved module-not-found - 0',
        'file:app.py:IMPORT:$root:1 import $root Base: resolved - `lib.py`/Base# 0.6',
        'file:app.py:IMPORT:$root:2 import $root Shape: resolved - `shapes/impl.py`/Shape# 0.6',
        'file:app.py:TYPE_DECL:A base $root Base: resolved - `lib.py`/Base# 0.8',
        'file:app.py:TYPE_DECL:B base $root Shape: resolved - `shapes/impl.py`/Shape# 0.8',
        // Decision 278: abc is a whole-module import of a module the workspace does not hold.
        'file:app.py:TYPE_DECL:B base $root abc.ABC: unresolved module-not-found - 0',
        // Decision 133: Inner's bases are evaluated in B's body, so their scope is B's TYPE_DECL id.
        'file:app.py:TYPE_DECL:B.Inner base file:app.py:TYPE_DECL:B A: resolved - `app.py`/A# 0.9',
        'file:app.py:TYPE_DECL:C base $root A: resolved - `app.py`/A# 0.9',
        `file:app.py:IMPORT:f:0 import ${F} helper: resolved - \`lib.py\`/helper(). 0.6`,
        `file:app.py:CALL:f:0 call ${F} helper: resolved - \`lib.py\`/helper(). 0.8`,
        `file:app.py:CALL:g:0 call ${G} helper: unresolved no-definition - 0`,
        // Loop 13 decision 596, the uses at $root: `abc` of B's base, and A's metaclass with its `abc`.
        'file:app.py:MODULE:$root reference $root abc: unresolved no-definition - 0',
        'file:app.py:MODULE:$root reference $root abc: unresolved no-definition - 0',
        'file:app.py:MODULE:$root reference $root abc.ABCMeta: unresolved module-not-found - 0',
      ].toSorted(),
    );
  });

  it('chain(python-path > null) and applyResolutions: INHERITS_FROM, IMPORTS and CALLS', async () => {
    const { applied, graph, report } = await resolutionLines(BASES);
    expect(graph).toEqual(applied);
    expect(applied).toEqual(
      [
        'CALLS file:app.py:CALL:f:0 -> `lib.py`/helper(). status=resolved',
        'IMPORTS file:app.py:IMPORT:$root:1 -> `lib.py`/Base# status=resolved',
        'IMPORTS file:app.py:IMPORT:$root:2 -> `shapes/impl.py`/Shape# status=resolved',
        'IMPORTS file:app.py:IMPORT:f:0 -> `lib.py`/helper(). status=resolved',
        'IMPORTS file:shapes/__init__.py:IMPORT:$root:0 -> `shapes/impl.py`/Shape# status=resolved',
        'INHERITS_FROM file:app.py:TYPE_DECL:A -> `lib.py`/Base# relation=extends',
        'INHERITS_FROM file:app.py:TYPE_DECL:B -> `shapes/impl.py`/Shape# relation=extends',
        'INHERITS_FROM file:app.py:TYPE_DECL:B.Inner -> `app.py`/A# relation=extends',
        'INHERITS_FROM file:app.py:TYPE_DECL:C -> `app.py`/A# relation=extends',
      ].toSorted(),
    );
    // Five bases (metaclass= is none), each kind its own denominator (INV-21); python-path looked at
    // every site, so null's "I never looked" replaces none of its reasons (decision 127).
    expect([report.siteCount.base, report.statusCount.base, report.unresolvedRate.base]).toEqual([
      5,
      { resolved: 4, unresolved: 1 },
      0.2,
    ]);
    expect(report.reasonCount).toEqual({
      'module-not-found': 3,
      'no-definition': 3,
    });
    expect(report.byResolver).toEqual({ 'python-path': 15 });
  });
});

// ── Builtin type bases (decision 132), class-level imports (133), wildcard re-exports (134), parsed ──

const POLISH = new Map([
  ['lib.py', 'class Mixin:\n    pass\n\n\ndef tool():\n    pass\n'],
  ['pkg/__init__.py', 'from .core import *\nfrom .extra import *\n'],
  [
    'pkg/core.py',
    [
      "__all__ = ['Engine', '_tune']",
      '',
      '',
      'class Engine(object):',
      '    pass',
      '',
      '',
      'def _tune():',
      '    pass',
      '',
      '',
      'def hidden():',
      '    pass',
      '',
    ].join('\n'),
  ],
  ['pkg/extra.py', 'def helper():\n    pass\n\n\ndef _private():\n    pass\n'],
  [
    'app.py',
    [
      'from pkg import Engine, _tune, hidden, helper, _private', // 0
      '',
      '',
      'class Service(Engine, ValueError):', // 3
      '    from lib import Mixin, tool', // 4
      '    t = tool()', // 5
      '    later = lambda: tool()', // 6
      '',
      '    class Inner(Mixin, KeyError):', // 8
      '        pass',
      '',
      '    def run(self):', // 11
      '        tool()', // 12
      '',
    ].join('\n'),
  ],
]);

/** A builtin type's SYMBOL, as Pass B mints it for a base site (decision 132). */
const STD = (name: string) => `site:python-stdlib\`${name}#`;

describe('builtin type bases, class scopes and wildcard re-exports on a parsed workspace (decisions 132, 133, 134)', () => {
  const SERVICE = 'file:app.py:TYPE_DECL:Service';

  it('python-path answers every site of every file, by its node and scope', async () => {
    const set = await extractAll(POLISH);
    const batches = await resolveAll(set, new PythonPathResolver());
    const got = batches.flatMap((b) =>
      b.resolutions.map((r) => {
        const site = set.files.get(b.diagnostics.filePath)?.refSites.find((s) => s.id === r.refId);
        const what = `${site?.nodeId ?? '?'} ${site?.kind ?? '?'} ${site?.scope ?? '?'} ${site?.nameParts.join('.') ?? '?'}`;
        return `${what}: ${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${String(r.confidence)}`;
      }),
    );
    const RUN = 'file:app.py:METHOD:Service.run';
    expect(got.toSorted()).toEqual(
      [
        'file:pkg/__init__.py:IMPORT:$root:0 import $root *: unresolved wildcard - 0',
        'file:pkg/__init__.py:IMPORT:$root:1 import $root *: unresolved wildcard - 0',
        'file:pkg/core.py:TYPE_DECL:Engine base $root object: external builtin site:python-stdlib`object# 1',
        // core's literal __all__ lists Engine and _tune and omits hidden; extra has none, so its
        // public helper is exported and its _private is not.
        'file:app.py:IMPORT:$root:0 import $root Engine: resolved - `pkg/core.py`/Engine# 0.6',
        'file:app.py:IMPORT:$root:0 import $root _tune: resolved - `pkg/core.py`/_tune(). 0.6',
        'file:app.py:IMPORT:$root:0 import $root hidden: unresolved name-not-exported - 0',
        'file:app.py:IMPORT:$root:0 import $root helper: resolved - `pkg/extra.py`/helper(). 0.6',
        'file:app.py:IMPORT:$root:0 import $root _private: unresolved name-not-exported - 0',
        `${SERVICE} base $root Engine: resolved - \`pkg/core.py\`/Engine# 0.8`,
        `${SERVICE} base $root ValueError: external builtin ${STD('ValueError')} 1`,
        `file:app.py:IMPORT:$root:1 import ${SERVICE} Mixin: resolved - \`lib.py\`/Mixin# 0.6`,
        `file:app.py:IMPORT:$root:1 import ${SERVICE} tool: resolved - \`lib.py\`/tool(). 0.6`,
        `file:app.py:CALL:$root:0 call ${SERVICE} tool: resolved - \`lib.py\`/tool(). 0.8`,
        // A class-level lambda's body is a function scope: the class's import is not visible.
        'file:app.py:CALL:$root:1 call $root tool: unresolved no-definition - 0',
        `${SERVICE}.Inner base ${SERVICE} Mixin: resolved - \`lib.py\`/Mixin# 0.8`,
        `${SERVICE}.Inner base ${SERVICE} KeyError: external builtin ${STD('KeyError')} 1`,
        `file:app.py:CALL:Service.run:0 call ${RUN} tool: unresolved no-definition - 0`,
      ].toSorted(),
    );
  });

  it('extracts the type SYMBOLs and the literal __all__ the answers stand on', async () => {
    const set = await extractAll(POLISH);
    const builtins = [...set.files.values()].flatMap((f) =>
      f.symbols.filter((s) => s.origin === 'builtin').map((s) => `${f.path} ${s.fqn}`),
    );
    expect(builtins.toSorted()).toEqual(
      [
        `app.py ${STD('ValueError')}`,
        `app.py ${STD('KeyError')}`,
        `pkg/core.py ${STD('object')}`,
      ].toSorted(),
    );
    const all = set.files
      .get(wp('pkg/core.py'))
      ?.nodes.find((n) => n.label === 'MEMBER' && n.properties['name'] === '__all__');
    expect(all?.properties['all_names']).toEqual(['Engine', '_tune']);
  });

  it('chain(python-path > null) and applyResolutions: INHERITS_FROM to the type SYMBOLs, IMPORTS, CALLS', async () => {
    const { applied, graph, report } = await resolutionLines(POLISH);
    expect(graph).toEqual(applied);
    expect(applied).toEqual(
      [
        'CALLS file:app.py:CALL:$root:0 -> `lib.py`/tool(). status=resolved',
        'IMPORTS file:app.py:IMPORT:$root:0 -> `pkg/core.py`/Engine# status=resolved',
        'IMPORTS file:app.py:IMPORT:$root:0 -> `pkg/core.py`/_tune(). status=resolved',
        'IMPORTS file:app.py:IMPORT:$root:0 -> `pkg/extra.py`/helper(). status=resolved',
        'IMPORTS file:app.py:IMPORT:$root:1 -> `lib.py`/Mixin# status=resolved',
        'IMPORTS file:app.py:IMPORT:$root:1 -> `lib.py`/tool(). status=resolved',
        `INHERITS_FROM ${SERVICE} -> \`pkg/core.py\`/Engine# relation=extends`,
        `INHERITS_FROM ${SERVICE} -> ${STD('ValueError')} relation=extends`,
        `INHERITS_FROM ${SERVICE}.Inner -> \`lib.py\`/Mixin# relation=extends`,
        `INHERITS_FROM ${SERVICE}.Inner -> ${STD('KeyError')} relation=extends`,
        `INHERITS_FROM file:pkg/core.py:TYPE_DECL:Engine -> ${STD('object')} relation=extends`,
      ].toSorted(),
    );
    // Five bases: two resolved in the index, three builtin types; every one has its edge.
    expect([report.siteCount.base, report.statusCount.base, report.droppedNoSymbol]).toEqual([
      5,
      { resolved: 2, external: 3 },
      0,
    ]);
  });
});

// ── Decisions 147 and 150: the harness's two examples (asyncio/events.py:813, copy.py:196), parsed ──

const PRECISION = new Map([
  [
    'app/events.py',
    [
      'class Policy:',
      '    def get_event_loop(self):',
      '        return None',
      '',
      '',
      'def get_event_loop_policy():',
      '    return Policy()',
      '',
      '',
      'def get_event_loop():',
      '    return get_event_loop_policy().get_event_loop()',
      '',
    ].join('\n'),
  ],
  [
    'app/copy.py',
    [
      'from app.events import get_event_loop',
      '',
      '',
      'def deepcopy(x, memo=None):',
      '    return x',
      '',
      '',
      // Module-level namesakes of the two local assignments below (review round two).
      'def append(x):',
      '    return x',
      '',
      '',
      'def run():',
      '    return None',
      '',
      '',
      'def _deepcopy_list(x, memo, deepcopy=deepcopy):',
      '    y = []',
      '    append = y.append',
      '    for a in x:',
      '        append(deepcopy(a, memo))',
      '    return y',
      '',
      '',
      'def uses():',
      '    run = get_event_loop',
      '    return run(), get_event_loop(), [get_event_loop() for get_event_loop in [run]]',
      '',
    ].join('\n'),
  ],
]);

const ev = (scope: string, n: number) => `file:app/events.py:CALL:${scope}:${String(n)}`;
const cp = (scope: string, n: number) => `file:app/copy.py:CALL:${scope}:${String(n)}`;

describe('expression receivers and locally bound names on a parsed workspace (decisions 147, 150)', () => {
  it('python-path answers every site of every file, by its node', async () => {
    const set = await extractAll(PRECISION);
    const batches = await resolveAll(set, new PythonPathResolver());
    const got = batches.flatMap((b) =>
      b.resolutions.map((r) => {
        const site = set.files.get(b.diagnostics.filePath)?.refSites.find((s) => s.id === r.refId);
        const what = `${site?.nodeId ?? '?'} ${site?.kind ?? '?'} ${site?.nameParts.join('.') ?? '?'}`;
        return `${what}: ${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${String(r.confidence)}`;
      }),
    );
    expect(got.toSorted()).toEqual(
      [
        `${ev('get_event_loop_policy', 0)} call Policy: resolved - \`app/events.py\`/Policy# 0.9`,
        // 147a: a method of a call result is not the module's get_event_loop.
        `${ev('get_event_loop', 0)} call get_event_loop: unresolved receiver-unknown - 0`,
        `${ev('get_event_loop', 1)} call get_event_loop_policy: resolved - \`app/events.py\`/get_event_loop_policy(). 0.9`,
        'file:app/copy.py:IMPORT:$root:0 import get_event_loop: resolved - `app/events.py`/get_event_loop(). 0.6',
        // 147b: a local assignment and a parameter (copy.py:196).
        `${cp('_deepcopy_list', 0)} call append: unresolved no-definition - 0`,
        `${cp('_deepcopy_list', 1)} call deepcopy: unresolved no-definition - 0`,
        `${cp('uses', 0)} call run: unresolved no-definition - 0`,
        // A comprehension's target binds only inside it: outside, the import answers.
        `${cp('uses', 1)} call get_event_loop: resolved - \`app/events.py\`/get_event_loop(). 0.8`,
        `${cp('uses', 2)} call get_event_loop: unresolved no-definition - 0`,
        // Loop 13 decision 596, the uses: a default of _deepcopy_list's parameter is read at $root, a
        // method of a parameter and a local variable are no function.
        'file:app/copy.py:MODULE:$root reference deepcopy: resolved - `app/copy.py`/deepcopy(). 0.9',
        'file:app/copy.py:METHOD:_deepcopy_list reference y.append: unresolved receiver-unknown - 0',
        'file:app/copy.py:METHOD:uses reference get_event_loop: resolved - `app/events.py`/get_event_loop(). 0.8',
        'file:app/copy.py:METHOD:uses reference run: unresolved no-definition - 0',
      ].toSorted(),
    );
  });

  it("chain(python-path > null) and applyResolutions: no edge for either, and no extractor's own", async () => {
    const { applied, graph } = await resolutionLines(PRECISION);
    expect(graph).toEqual(applied);
    expect(applied).toEqual(
      [
        'CALLS file:app/events.py:CALL:get_event_loop_policy:0 -> `app/events.py`/Policy# status=resolved',
        'CALLS file:app/events.py:CALL:get_event_loop:1 -> `app/events.py`/get_event_loop_policy(). status=resolved',
        'CALLS file:app/copy.py:CALL:uses:1 -> `app/events.py`/get_event_loop(). status=resolved',
        'IMPORTS file:app/copy.py:IMPORT:$root:0 -> `app/events.py`/get_event_loop(). status=resolved',
      ].toSorted(),
    );
  });
});

// ── U6c.2d part R (controller decisions 163a, 163b, 135, 136) ──

// The stdlib and yggdrasil shapes the decisions name: importlib/_abc.py's `import abc` and
// asyncio/events.py's `import subprocess` (a package's own directory is never searched for an
// absolute import, 163a), a script directory searched last, a PEP 420 namespace package's
// `from . import b` and `from .. import b` (163b), a package's own `from . import core` after a
// binding of core (135), and a wildcard whose module only imports the name (136).
const PART_R = new Map([
  ['abc.py', 'class ABC:\n    pass\n'],
  ['importlib/__init__.py', '# package\n'],
  ['importlib/abc.py', 'X = 1\n'],
  ['importlib/_abc.py', 'import abc\n'],
  ['subprocess.py', 'def run():\n    pass\n'],
  ['asyncio/__init__.py', '# package\n'],
  ['asyncio/events.py', 'import subprocess\nfrom subprocess import run\n'],
  ['asyncio/subprocess.py', 'from . import events\n'],
  ['tools/run.py', 'from helper import go\n'],
  ['tools/helper.py', 'def go():\n    pass\n'],
  ['ns/a.py', 'from . import b\n'],
  ['ns/b.py', 'X = 1\n'],
  ['ns/sub/c.py', 'from .. import b\n'],
  ['pkg/__init__.py', 'from .impl import core\nfrom . import core\n'],
  ['pkg/impl.py', 'def core():\n    pass\n'],
  ['pkg/core.py', 'X = 1\n'],
  ['wild/__init__.py', 'from .mid import *\n'],
  ['wild/mid.py', 'from .impl import Engine\n'],
  ['wild/impl.py', 'class Engine:\n    pass\n'],
  ['app.py', 'from pkg import core\nfrom wild import Engine\n'],
]);

const imp = (file: string, n: number) => `file:${file}:IMPORT:$root:${String(n)}`;

describe('absolute imports, namespace packages, own submodules and wildcard imports on a parsed workspace (decisions 163a, 163b, 135, 136)', () => {
  it('python-path answers every site of every file, with the module an unresolved one found', async () => {
    const set = await extractAll(PART_R);
    const batches = await resolveAll(set, new PythonPathResolver());
    const got = batches.flatMap((b) =>
      b.resolutions.map((r) => {
        const site = set.files.get(b.diagnostics.filePath)?.refSites.find((s) => s.id === r.refId);
        const what = `${site?.nodeId ?? '?'} ${site?.kind ?? '?'} ${site?.nameParts.join('.') ?? '?'}`;
        return `${what}: ${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${String(r.confidence)} ${r.module ?? '-'}`;
      }),
    );
    expect(got.toSorted()).toEqual(
      [
        // Sprint 93a (decision 303): each module found is resolved to its own SYMBOL, no module carried.
        `${imp('importlib/_abc.py', 0)} import abc: resolved - \`abc.py\`/ 0.6 -`,
        `${imp('asyncio/events.py', 0)} import subprocess: resolved - \`subprocess.py\`/ 0.6 -`,
        `${imp('asyncio/events.py', 1)} import run: resolved - \`subprocess.py\`/run(). 0.6 -`,
        `${imp('asyncio/subprocess.py', 0)} import events: resolved - \`asyncio/events.py\`/ 0.6 -`,
        `${imp('tools/run.py', 0)} import go: resolved - \`tools/helper.py\`/go(). 0.6 -`,
        `${imp('ns/a.py', 0)} import b: resolved - \`ns/b.py\`/ 0.6 -`,
        `${imp('ns/sub/c.py', 0)} import b: resolved - \`ns/b.py\`/ 0.6 -`,
        `${imp('pkg/__init__.py', 0)} import core: resolved - \`pkg/impl.py\`/core(). 0.6 -`,
        `${imp('pkg/__init__.py', 1)} import core: resolved - \`pkg/impl.py\`/core(). 0.6 -`,
        `${imp('wild/__init__.py', 0)} import *: unresolved wildcard - 0 -`,
        `${imp('wild/mid.py', 0)} import Engine: resolved - \`wild/impl.py\`/Engine# 0.6 -`,
        `${imp('app.py', 0)} import core: resolved - \`pkg/impl.py\`/core(). 0.6 -`,
        `${imp('app.py', 1)} import Engine: resolved - \`wild/impl.py\`/Engine# 0.6 -`,
      ].toSorted(),
    );
  });

  it('chain(python-path > null) and applyResolutions: the IMPORTS edges, and the carrier the import-cycle rule reads', async () => {
    const { applied, graph } = await resolutionLines(PART_R);
    expect(graph).toEqual(applied);
    expect(applied).toEqual(
      [
        `IMPORTS ${imp('asyncio/events.py', 1)} -> \`subprocess.py\`/run(). status=resolved`,
        // Sprint 93a (decision 303): the five module answers write their edges.
        `IMPORTS ${imp('asyncio/events.py', 0)} -> \`subprocess.py\`/ status=resolved`,
        `IMPORTS ${imp('asyncio/subprocess.py', 0)} -> \`asyncio/events.py\`/ status=resolved`,
        `IMPORTS ${imp('importlib/_abc.py', 0)} -> \`abc.py\`/ status=resolved`,
        `IMPORTS ${imp('ns/a.py', 0)} -> \`ns/b.py\`/ status=resolved`,
        `IMPORTS ${imp('ns/sub/c.py', 0)} -> \`ns/b.py\`/ status=resolved`,
        `IMPORTS ${imp('tools/run.py', 0)} -> \`tools/helper.py\`/go(). status=resolved`,
        `IMPORTS ${imp('pkg/__init__.py', 0)} -> \`pkg/impl.py\`/core(). status=resolved`,
        `IMPORTS ${imp('pkg/__init__.py', 1)} -> \`pkg/impl.py\`/core(). status=resolved`,
        `IMPORTS ${imp('wild/mid.py', 0)} -> \`wild/impl.py\`/Engine# status=resolved`,
        `IMPORTS ${imp('app.py', 0)} -> \`pkg/impl.py\`/core(). status=resolved`,
        `IMPORTS ${imp('app.py', 1)} -> \`wild/impl.py\`/Engine# status=resolved`,
      ].toSorted(),
    );
    const set = await extractAll(PART_R);
    const chain = new ChainResolver([new PythonPathResolver(), new NullResolver()]);
    const { nodeProperties } = applyResolutions(set, await resolveAll(set, chain));
    // Sprint 89c rework (decision 273): every IMPORT now carries target_symbol, so the carrier the
    // import-cycle rule reads is the IMPORTs with resolution_status, as before.
    const carrier = [...nodeProperties]
      .filter(([, p]) => p['resolution_status'] !== undefined)
      .map(([id, p]) =>
        [id, p['resolution_status'], p['resolution_reason'], p['target_module']]
          .map((v) => (typeof v === 'string' ? v : JSON.stringify(v)))
          .join(' '),
      );
    expect(carrier.toSorted()).toEqual(
      [
        // Sprint 93a (decision 303): the module answers write edges, so only the wildcard is carried.
        `${imp('wild/__init__.py', 0)} ["unresolved"] ["wildcard"] [""]`,
      ].toSorted(),
    );
    // Sprint 89c (decision 273): each IMPORT's target_symbol, one entry per bound name, is the
    // SYMBOL of the IMPORTS edge above that name wrote, '' for a name that wrote none.
    expect(
      [...nodeProperties]
        .map(([id, p]) => `${id} ${JSON.stringify(p['target_symbol'])}`)
        .toSorted(),
    ).toEqual(
      [
        `${imp('importlib/_abc.py', 0)} ["\`abc.py\`/"]`,
        `${imp('asyncio/events.py', 0)} ["\`subprocess.py\`/"]`,
        `${imp('asyncio/events.py', 1)} ["\`subprocess.py\`/run()."]`,
        `${imp('asyncio/subprocess.py', 0)} ["\`asyncio/events.py\`/"]`,
        `${imp('tools/run.py', 0)} ["\`tools/helper.py\`/go()."]`,
        `${imp('ns/a.py', 0)} ["\`ns/b.py\`/"]`,
        `${imp('ns/sub/c.py', 0)} ["\`ns/b.py\`/"]`,
        `${imp('pkg/__init__.py', 0)} ["\`pkg/impl.py\`/core()."]`,
        `${imp('pkg/__init__.py', 1)} ["\`pkg/impl.py\`/core()."]`,
        `${imp('wild/__init__.py', 0)} [""]`,
        `${imp('wild/mid.py', 0)} ["\`wild/impl.py\`/Engine#"]`,
        `${imp('app.py', 0)} ["\`pkg/impl.py\`/core()."]`,
        `${imp('app.py', 1)} ["\`wild/impl.py\`/Engine#"]`,
      ].toSorted(),
    );
  });
});

// ── U6c.2d part F (controller decision 166): try/except ImportError fallbacks ──

// The stdlib shapes the decision names: argparse.py's gettext fallback defs (a call in a method
// answers the try body's import), zoneinfo's `_zoneinfo` C module (the try body's import is
// module-not-found, so a re-exporter's answer is module-not-found too: that is the rule), dbm's
// `ndbm = None` (the MEMBER is passed over; the try body's absolute `from dbm import ndbm` then reads
// itself until reexport-depth: CPython gives the submodule dbm/ndbm.py, decision 135 covers only
// `from . import N`), a function and a class body, and an `except Exception:` control.
const FALLBACKS = new Map([
  ['gettext.py', 'def gettext(m):\n    return m\n\n\ndef ngettext(s, p, n):\n    return s\n'],
  ['fallback.py', 'def gettext(m):\n    return m\n'],
  [
    'argparse.py',
    'try:\n    from gettext import gettext as _, ngettext\nexcept ImportError:\n    def _(message):\n        return message\n    def ngettext(s, p, n):\n        return s\n\n\nclass Parser:\n    def error(self):\n        _("x")\n        ngettext("a", "b", 1)\n',
  ],
  [
    'zoneinfo/__init__.py',
    'try:\n    from _zoneinfo import ZoneInfo\nexcept ImportError:\n    from ._zoneinfo import ZoneInfo\n',
  ],
  ['zoneinfo/_zoneinfo.py', 'class ZoneInfo:\n    pass\n'],
  ['tz.py', 'from zoneinfo import ZoneInfo\nZoneInfo()\n'],
  ['dbm/__init__.py', 'try:\n    from dbm import ndbm\nexcept ImportError:\n    ndbm = None\n'],
  ['dbm/ndbm.py', 'X = 1\n'],
  [
    'fn.py',
    'def load():\n    try:\n        from gettext import gettext\n    except ImportError:\n        from fallback import gettext\n    gettext("x")\n\n\nclass Box:\n    try:\n        from gettext import ngettext\n    except ModuleNotFoundError:\n        def ngettext(self):\n            pass\n    n = ngettext("a", "b", 1)\n',
  ],
  [
    'plain.py',
    'try:\n    from gettext import gettext\nexcept Exception:\n    def gettext(m):\n        return m\ngettext("x")\n',
  ],
]);

const GETTEXT = '`gettext.py`/gettext().';
const NGETTEXT = '`gettext.py`/ngettext().';

describe('try/except ImportError fallbacks on a parsed workspace (decision 166)', () => {
  it('python-path answers every site of every file: the try body binding decides', async () => {
    const set = await extractAll(FALLBACKS);
    const batches = await resolveAll(set, new PythonPathResolver());
    const got = batches.flatMap((b) =>
      b.resolutions.map((r) => {
        const site = set.files.get(b.diagnostics.filePath)?.refSites.find((s) => s.id === r.refId);
        const what = `${site?.nodeId ?? '?'} ${site?.kind ?? '?'} ${site?.nameParts.join('.') ?? '?'}`;
        return `${what}: ${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${String(r.confidence)} ${r.module ?? '-'}`;
      }),
    );
    expect(got.toSorted()).toEqual(
      [
        `${imp('argparse.py', 0)} import gettext: resolved - ${GETTEXT} 0.6 -`,
        `${imp('argparse.py', 0)} import ngettext: resolved - ${NGETTEXT} 0.6 -`,
        // The fallback defs `_` and `ngettext` are passed over: the $root import answers (rule 3).
        `file:argparse.py:CALL:Parser.error:0 call _: resolved - ${GETTEXT} 0.8 -`,
        `file:argparse.py:CALL:Parser.error:1 call ngettext: resolved - ${NGETTEXT} 0.8 -`,
        `${imp('zoneinfo/__init__.py', 0)} import ZoneInfo: unresolved module-not-found - 0 -`,
        // The fallback site's own answer is its own module's.
        `${imp('zoneinfo/__init__.py', 1)} import ZoneInfo: resolved - \`zoneinfo/_zoneinfo.py\`/ZoneInfo# 0.6 -`,
        `${imp('tz.py', 0)} import ZoneInfo: unresolved module-not-found - 0 zoneinfo/__init__.py`,
        'file:tz.py:CALL:$root:0 call ZoneInfo: unresolved no-definition - 0 -',
        `${imp('dbm/__init__.py', 0)} import ndbm: unresolved reexport-depth - 0 dbm/__init__.py`,
        `file:fn.py:IMPORT:load:0 import gettext: resolved - ${GETTEXT} 0.6 -`,
        'file:fn.py:IMPORT:load:1 import gettext: resolved - `fallback.py`/gettext(). 0.6 -',
        // A function's fallback import does not shadow its try body's.
        `file:fn.py:CALL:load:0 call gettext: resolved - ${GETTEXT} 0.8 -`,
        `${imp('fn.py', 0)} import ngettext: resolved - ${NGETTEXT} 0.6 -`,
        // A class body's fallback def binds nothing locally: the class-scope import answers.
        `file:fn.py:CALL:$root:0 call ngettext: resolved - ${NGETTEXT} 0.8 -`,
        `${imp('plain.py', 0)} import gettext: resolved - ${GETTEXT} 0.6 -`,
        // `except Exception` is no import fallback (166): it runs whatever failed, so either may be bound.
        `file:plain.py:CALL:$root:0 call gettext: ambiguous - ${GETTEXT} 0.5 -`,
        // Loop 13 decision 596: what an except clause names is read as a value, and is no function here.
        ...[
          'argparse.py:MODULE:$root reference ImportError',
          'zoneinfo/__init__.py:MODULE:$root reference ImportError',
          'dbm/__init__.py:MODULE:$root reference ImportError',
          'fn.py:METHOD:load reference ImportError',
          'fn.py:MODULE:$root reference ModuleNotFoundError',
          'plain.py:MODULE:$root reference Exception',
        ].map((use) => `file:${use}: unresolved no-definition - 0 -`),
      ].toSorted(),
    );
  });

  it('chain(python-path > null) and applyResolutions: IMPORTS and CALLS to the try body binding', async () => {
    const { applied } = await resolutionLines(FALLBACKS);
    expect(applied).toEqual(
      [
        `IMPORTS ${imp('argparse.py', 0)} -> ${GETTEXT} status=resolved`,
        `IMPORTS ${imp('argparse.py', 0)} -> ${NGETTEXT} status=resolved`,
        `CALLS file:argparse.py:CALL:Parser.error:0 -> ${GETTEXT} status=resolved`,
        `CALLS file:argparse.py:CALL:Parser.error:1 -> ${NGETTEXT} status=resolved`,
        `IMPORTS ${imp('zoneinfo/__init__.py', 1)} -> \`zoneinfo/_zoneinfo.py\`/ZoneInfo# status=resolved`,
        `IMPORTS file:fn.py:IMPORT:load:0 -> ${GETTEXT} status=resolved`,
        'IMPORTS file:fn.py:IMPORT:load:1 -> `fallback.py`/gettext(). status=resolved',
        `CALLS file:fn.py:CALL:load:0 -> ${GETTEXT} status=resolved`,
        `IMPORTS ${imp('fn.py', 0)} -> ${NGETTEXT} status=resolved`,
        `CALLS file:fn.py:CALL:$root:0 -> ${NGETTEXT} status=resolved`,
        `IMPORTS ${imp('plain.py', 0)} -> ${GETTEXT} status=resolved`,
        `CALLS file:plain.py:CALL:$root:0 -> ${GETTEXT} status=ambiguous`,
        'CALLS file:plain.py:CALL:$root:0 -> `plain.py`/gettext(). status=ambiguous',
      ].toSorted(),
    );
  });
});
