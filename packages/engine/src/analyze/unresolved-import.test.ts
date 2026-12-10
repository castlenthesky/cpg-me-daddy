// U6d.1b part 2 (BMO-144 acceptance 4, 6, 7; controller decisions 146, 155, 160 (3), 161): the
// unresolved-import rule. Sprint 61 (U6c.2d, decision 164a): name-not-exported is flagged again, at the
// config's severity, and a main-only import (decision 164b) is read like any other. Expected values come from unresolved-import.ts's doc comment and decision
// 161, applied by hand to each row of the table below and to the engine fixture's Python source.
// Nothing is captured from running the rule.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  isWorkspacePath,
  type GraphEdge,
  type GraphNode,
  type GraphPayload,
  type WorkspacePath,
} from '@cpg/model';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import type { StoreTarget } from '../port';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type Finding, type FindingSeverity } from './types';
import { RUNTIME_MODULES, unresolvedImports } from './unresolved-import';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const MOD = (file: string): string => `file:${file}:MODULE:$root`;
const IMP = (line: number): string => `file:app/main.py:IMPORT:$root:${String(line)}`;

/**
 * The workspace's MODULE files. Top-level names it defines: app, pkg, solo, stubs (a .pyi), nsdir (a
 * directory with no __init__), packages and ygg (below `src`), lib, inner and deep (below each of two
 * `src`), os. Not: numpy (only a FILE node names numpy/core.py), pkgextra, svc, core, src, ghost (an
 * IMPORT's file with no MODULE).
 */
const MODULE_FILES = [
  'app/main.py',
  'app/other.py',
  'pkg/__init__.py',
  'pkg/mod.py',
  'solo.py',
  'stubs.pyi',
  'nsdir/sub/x.py',
  'packages/svc/src/ygg/core.py',
  'lib/src/inner/src/deep.py',
  'os.py',
];

/**
 * One IMPORT of app/main.py per row: `<line> <scope> <statement> | <answer per bound name>`.
 * Scope: `mod` (its MODULE DECLARES it), `tc` (and `is_type_only`), `main` (and `is_main_only`, sprint
 * 61), `nonames` (no `imported_names`),
 * `dup` (a second node of the same id follows, carrying name-not-exported: review r2-1), `fn` /
 * `class` (a METHOD / TYPE_DECL DECLARES it), `none` (no DECLARES), `noloc` (no range), `nomod` (its
 * `data.file` is ghost.py, which has no MODULE).
 * Statement: `from <source_text> import <a>,<b>` (`-` no source_text, `#5` the number 5 as a name)
 * or `import <a>,<b>` (source_text `a,b`, imported_names `[]`).
 * Answer: `=<status>` an IMPORTS edge (`=` no data, `=''` status '', `=#7` status 7); a carrier name
 * `!<reason>` (status unresolved), `!<reason>><target_module>`, or `!:<status>` (reason '').
 */
const ROWS = `
   1 mod     from .gone import x                | !module-not-found
   2 mod     from . import y                    | !module-not-found
   3 mod     from pkg.missing import zed,alpha  | !module-not-found !module-not-found
   4 mod     import numpy,solo.gone,pkg         | !module-not-found !module-not-found !module-binding>pkg/__init__.py
   5 mod     import stubs.x                     | !module-not-found
   6 mod     import nsdir.y                     | !module-not-found
   7 mod     import ygg.missing                 | !module-not-found
   8 mod     import inner.q                     | !module-not-found
   9 mod     import deep.z                      | !module-not-found
  10 tc      from .typed import T               | !module-not-found
  11 mod     from pkg.chain import N            | !reexport-depth>pkg/mod.py
  12 mod     from .rel import a,b               | =resolved !reexport-depth>app/other.py
  13 mod     import os.pathlib                  | !module-not-found
  14 nonames import solo.q                      | !module-not-found !module-not-found
  15 mod     from - import n                    | !reexport-depth>pkg/mod.py
  16 mod     from .gone import #5               | !module-not-found
  17 dup     from .dup import q                 | !module-not-found
  18 mod     import numpy.linalg                | !module-not-found
  19 mod     import pkgextra.y                  | !module-not-found
  20 mod     import svc.x                       | !module-not-found
  21 mod     import core.q                      | !module-not-found
  22 mod     import src.q                       | !module-not-found
  23 mod     import ghost.q                     | !module-not-found
  24 mod     from .reex import thing            | !module-not-found>app/other.py
  25 mod     from pkg import thing2             | !module-not-found>pkg/__init__.py
  26 mod     from os.path import join           | !module-not-found
  27 mod     import os.path                     | !module-not-found
  28 mod     from os.path.sub import q          | !module-not-found
  29 mod     import os.path,numpy               | !module-binding>os.py !module-not-found
  30 mod     from pkg import hidden             | !name-not-exported>pkg/__init__.py
  31 mod     from pkg import *                  | !wildcard
  32 mod     from . import sub                  | !module-binding>app/other.py
  33 mod     from .x import y                   | !:external
  34 mod     from .tail import q                | !:unresolved
  35 mod     from .gone2 import w               | =resolved
  36 mod     from pkg.e import u,v              | =external =ambiguous
  37 mod     from pkg.f import p                | =
  38 mod     from pkg.g import p                | =''
  39 mod     from pkg.h import p                | =#7
  40 mod     import bare                        |
  41 fn      from .infn import q                | !module-not-found
  42 class   from .incls import q               | !module-not-found
  43 none    from .orphan import q              | !module-not-found
  44 noloc   from .noloc import q,r             | =resolved !module-not-found
  45 nomod   from .ghost import q,r             | =resolved !module-not-found
  46 mod     from os.path import deep           | !reexport-depth>os.py
  47 mod     import os.path.x                   | !module-not-found>os.py
  48 mod     from - import n2                   | !module-not-found
  49 tc      import numpy                       | !module-not-found
  50 tc      from .typed2 import U              | =resolved
  51 tc      from pkg import hidden2            | !name-not-exported>pkg/__init__.py
  52 mod     from os.path import nothere        | !name-not-exported>os.py
  53 main    from .gonemain import w            | !module-not-found
  54 main    from pkg import hidden3            | !name-not-exported>pkg/__init__.py
  55 main    from .reexmain import v            | =resolved
`;

interface Row {
  readonly line: number;
  readonly scope: string;
  readonly answers: readonly string[];
}

const READ_SCOPES = new Set(['mod', 'tc', 'main', 'nonames', 'dup']);

function parseRows(table: string): readonly (Row & { readonly statement: string })[] {
  return table
    .split('\n')
    .map((raw) => raw.trim())
    .filter((raw) => raw !== '')
    .map((raw) => {
      const [left = '', right = ''] = raw.split('|');
      const match = /^(\d+)\s+(\S+)\s+(.+)$/.exec(left.trim());
      if (match === null) throw new Error(`bad row: ${raw}`);
      const [, line = '', scope = '', statement = ''] = match;
      const answers = right.trim().split(/\s+/).filter(Boolean);
      return { line: Number(line), scope, statement: statement.trim(), answers };
    });
}

function statementData(statement: string, scope: string): Record<string, unknown> {
  const from = /^from (\S+) import (.+)$/.exec(statement);
  if (from !== null) {
    const [, source = '', names = ''] = from;
    const imported = names.split(',').map((n) => (n.startsWith('#') ? Number(n.slice(1)) : n));
    return { ...(source === '-' ? {} : { source_text: source }), imported_names: imported };
  }
  const source = statement.replace(/^import /, '');
  return { source_text: source, ...(scope === 'nonames' ? {} : { imported_names: [] }) };
}

function edgeData(token: string): Readonly<Record<string, unknown>> | undefined {
  const status = token.slice(1);
  if (status === '') return undefined;
  if (status === "''") return { status: '' };
  if (status.startsWith('#')) return { status: Number(status.slice(1)) };
  return { status };
}

/** `[status, reason, target_module]` of a carrier token, `['', '', '']` for an edge token. */
function carrierEntry(token: string): readonly [string, string, string] {
  if (token.startsWith('=')) return ['', '', ''];
  const body = token.slice(1);
  if (body.startsWith(':')) return [body.slice(1), '', ''];
  const [reason = '', target = ''] = body.split('>');
  return ['unresolved', reason, target];
}

/** What the second node of a `dup` row's id carries instead (review r2-1). */
const DUP_LATER = { resolution_status: ['unresolved'], resolution_reason: ['name-not-exported'] };

function tablePayload(table: string): GraphPayload {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  for (const file of MODULE_FILES) {
    nodes.push({ id: MOD(file), type: 'MODULE', data: { file, range: '1:0-200:0' } });
  }
  nodes.push({ id: 'file:numpy/core.py', type: 'FILE', data: { file: 'numpy/core.py' } });
  const method = 'file:app/main.py:METHOD:fn';
  const klass = 'file:app/main.py:TYPE_DECL:K';
  nodes.push({ id: method, type: 'METHOD', data: { file: 'app/main.py', range: '150:0-160:0' } });
  nodes.push({ id: klass, type: 'TYPE_DECL', data: { file: 'app/main.py', range: '170:0-180:0' } });
  edges.push({ source: MOD('app/main.py'), target: method, type: 'DECLARES' });
  edges.push({ source: MOD('app/main.py'), target: klass, type: 'DECLARES' });

  for (const { line, scope, statement, answers } of parseRows(table)) {
    const id = IMP(line);
    const entries = answers.map(carrierEntry);
    const carried = entries.some(([status]) => status !== '');
    const pick = (i: number) => entries.map((entry) => entry[i]);
    const data = {
      file: scope === 'nomod' ? 'ghost.py' : 'app/main.py',
      ...(scope === 'noloc' ? {} : { range: `${String(line)}:0-${String(line)}:30` }),
      is_type_only: scope === 'tc',
      ...(scope === 'main' ? { is_main_only: true } : {}),
      ...statementData(statement, scope),
      ...(carried
        ? { resolution_status: pick(0), resolution_reason: pick(1), target_module: pick(2) }
        : {}),
    };
    nodes.push({ id, type: 'IMPORT', data });
    // Round two (review r2-1): the second node of the id differs, so only reading the first is right.
    if (scope === 'dup') nodes.push({ id, type: 'IMPORT', data: { ...data, ...DUP_LATER } });
    const declarer = scope === 'fn' ? method : scope === 'class' ? klass : MOD('app/main.py');
    if (scope !== 'none') edges.push({ source: declarer, target: id, type: 'DECLARES' });
    for (const [k, token] of answers.entries()) {
      if (!token.startsWith('=')) continue;
      const edge = edgeData(token);
      const target = `sym:${String(line)}:${String(k)}`;
      edges.push(
        edge === undefined
          ? { source: id, target, type: 'IMPORTS' }
          : { source: id, target, type: 'IMPORTS', data: edge },
      );
    }
  }
  return { seq: 0, nodes, edges };
}

const at = (line: number, message: string, severity: FindingSeverity = 'warning'): Finding => ({
  ruleId: 'unresolved-import',
  severity,
  message: `unresolved import: ${message}`,
  file: wp('app/main.py'),
  range: { startRow: line - 1, startColumn: 0, endRow: line - 1, endColumn: 30 },
  nodeIds: [IMP(line)],
});

/** The table's findings under the defaults, in compareFindings order (line, then message). */
const FINDINGS: readonly Finding[] = [
  at(1, 'x from .gone (module-not-found)'),
  at(2, 'y from . (module-not-found)'),
  at(3, 'alpha from pkg.missing (module-not-found)'),
  at(3, 'zed from pkg.missing (module-not-found)'),
  at(4, 'solo.gone (module-not-found)'),
  at(5, 'stubs.x (module-not-found)'),
  at(6, 'nsdir.y (module-not-found)'),
  at(7, 'ygg.missing (module-not-found)'),
  at(8, 'inner.q (module-not-found)'),
  at(9, 'deep.z (module-not-found)'),
  at(10, 'T from .typed (module-not-found)'),
  at(11, 'N from pkg.chain (reexport-depth)', 'info'),
  at(12, 'b from .rel (reexport-depth)', 'info'),
  at(13, 'os.pathlib (module-not-found)'),
  at(14, 'solo.q (module-not-found)'),
  at(14, 'solo.q (module-not-found)'),
  at(15, 'n from  (reexport-depth)', 'info'),
  at(16, ' from .gone (module-not-found)'),
  at(17, 'q from .dup (module-not-found)'),
  // Decision 164a: name-not-exported is flagged at the config's severity (a type-only one too).
  at(30, 'hidden from pkg (name-not-exported)'),
  at(51, 'hidden2 from pkg (name-not-exported)'),
  // Decision 164b: a main-only import is still checked.
  at(53, 'w from .gonemain (module-not-found)'),
  at(54, 'hidden3 from pkg (name-not-exported)'),
];

/**
 * Rows 1-40 and 46-55 are read (41-45 count nothing). By key, the rows that give each count. Round two
 * (review r2-2..4): a runtime module before reexport-depth and before a re-export's module-not-found
 * (46, 47), an absent source_text's module-not-found (48), and type-only names that are not broken
 * (49-51). Sprint 61: a runtime module before name-not-exported (52), main-only names (53-55).
 */
const SKIPPED = {
  'module-not-found': 10, // 4 numpy, 18-23, 29 numpy, 48, 49
  'module-binding': 2, // 4 pkg, 32
  'module-not-found-via-reexport': 2, // 24, 25
  'runtime-module': 7, // 26, 27, 28, 29 os.path (a module-binding), 46, 47, 52
  wildcard: 1, // 31
  external: 2, // 33 (a carrier status), 36 (an edge)
  unresolved: 1, // 34
  resolved: 4, // 12, 35, 50, 55
  ambiguous: 1, // 36
  unknown: 3, // 37, 38, 39
  'no-edge': 1, // 40
};

const withSeverity = (severity: FindingSeverity): AnalyzeConfig => ({
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    'unresolved-import': { enabled: true, severity },
  },
});

describe('unresolvedImports (BMO-144 acceptance 4; decisions 146, 155, 161)', () => {
  it('the table: one finding per broken name, each near-miss counted by its key', () => {
    expect(unresolvedImports(tablePayload(ROWS), ANALYZE_DEFAULTS)).toStrictEqual({
      findings: FINDINGS,
      skipped: { IMPORTS: SKIPPED },
    });
  });

  it.each(['error', 'info'] as const)(
    "severity %s: module-not-found and name-not-exported take the config's, reexport-depth stays info (161d)",
    (severity) => {
      const got = unresolvedImports(tablePayload(ROWS), withSeverity(severity));
      expect(got.findings).toStrictEqual(
        FINDINGS.map((f) => (f.severity === 'info' ? f : { ...f, severity })),
      );
    },
  );

  it('the counts plus the findings are the edges, carrier names and bare IMPORTs read (57)', () => {
    const read = parseRows(ROWS).filter((row) => READ_SCOPES.has(row.scope));
    const expected = read.reduce((n, row) => n + Math.max(row.answers.length, 1), 0);
    const got = unresolvedImports(tablePayload(ROWS), ANALYZE_DEFAULTS);
    const counted = Object.values(got.skipped.IMPORTS ?? {}).reduce((n, k) => n + k, 0);
    expect([expected, counted + got.findings.length]).toEqual([57, 57]);
  });

  it('an empty payload: no finding, an empty IMPORTS tally', () => {
    const empty: GraphPayload = { seq: 0, nodes: [], edges: [] };
    expect(unresolvedImports(empty, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [],
      skipped: { IMPORTS: {} },
    });
  });

  it("RUNTIME_MODULES is decision 161b's one entry", () => {
    expect(RUNTIME_MODULES).toEqual(['os.path']);
  });
});

// ── the engine fixture: a Python workspace indexed in memory (acceptance 7) ──

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function indexedPayload(spec: Readonly<Record<string, string>>): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-unresolved-'));
  roots.push(root);
  for (const [path, text] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(abs), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(abs, text);
  }
  const engine = createEngine({
    version: '0',
    consumers: { inspect: false, store: 'memory', vscode: false },
  });
  const session = await engine.connect(TARGET, { readOnly: false });
  const never = new AbortController().signal;
  await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, never);
  return engine.inspect(session, { root });
}

/**
 * pkg/a.py, by line: numpy (third-party: no finding), pkg.missing (pkg is a workspace package: a
 * finding), .gone (relative, no file: a finding), pkg.b (resolved: an edge), pkg.r's StringIO
 * (pkg/r.py found, then io is not: via a re-export), os.path (os.py is indexed, os/path is not: a
 * runtime module), typing (not indexed), .typed under `if TYPE_CHECKING:` (type-only, read: a
 * finding), .infn in a function (not read). deep/use.py's N passes r1 .. r6, one hop each, so the
 * sixth re-export is reexport-depth (MAX_REEXPORT_HOPS 5); r1 .. r6 themselves resolve to r7's N.
 */
const WORKSPACE: Readonly<Record<string, string>> = {
  'pkg/__init__.py': '',
  'pkg/a.py': [
    'import numpy',
    'from pkg.missing import x',
    'from .gone import y',
    'from pkg.b import g',
    'from pkg.r import StringIO',
    'import os.path',
    'from typing import TYPE_CHECKING',
    'if TYPE_CHECKING:',
    '    from .typed import T',
    '',
    '',
    'def f():',
    '    from .infn import z',
    '',
  ].join('\n'),
  'pkg/b.py': 'def g():\n    pass\n',
  'pkg/r.py': 'from io import StringIO\n',
  'os.py': '',
  'deep/__init__.py': '',
  'deep/r1.py': 'from deep.r2 import N\n',
  'deep/r2.py': 'from deep.r3 import N\n',
  'deep/r3.py': 'from deep.r4 import N\n',
  'deep/r4.py': 'from deep.r5 import N\n',
  'deep/r5.py': 'from deep.r6 import N\n',
  'deep/r6.py': 'from deep.r7 import N\n',
  'deep/r7.py': 'N = 1\n',
  'deep/use.py': 'from deep.r1 import N\n',
};

const dataOf = (payload: GraphPayload, id: string) => payload.nodes.find((n) => n.id === id)?.data;

const indexedAt = (
  file: string,
  n: number,
  row: number,
  startColumn: number,
  endColumn: number,
  message: string,
  severity: FindingSeverity = 'warning',
): Finding => ({
  ruleId: 'unresolved-import',
  severity,
  message: `unresolved import: ${message}`,
  file: wp(file),
  range: { startRow: row, startColumn, endRow: row, endColumn },
  nodeIds: [`file:${file}:IMPORT:$root:${String(n)}`],
});

describe('unresolvedImports on an indexed payload (acceptance 7; decision 161 invariants)', () => {
  it('flags the broken names only, and counts the rest by reason', async () => {
    const payload = await indexedPayload(WORKSPACE);
    // Preconditions (part 1's carrier, decisions 148, 155): the re-export reached its module, the
    // deep chain stopped at the sixth hop, and the function's import exists (only scope leaves it out).
    const reexport = dataOf(payload, 'file:pkg/a.py:IMPORT:$root:4');
    expect(reexport?.['target_module']).toEqual(['pkg/r.py']);
    const deep = dataOf(payload, 'file:deep/use.py:IMPORT:$root:0');
    expect(deep?.['resolution_reason']).toEqual(['reexport-depth']);
    const inFunction = dataOf(payload, 'file:pkg/a.py:IMPORT:f:0');
    expect(inFunction?.['resolution_reason']).toEqual(['module-not-found']);

    expect(unresolvedImports(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        indexedAt('deep/use.py', 0, 0, 0, 21, 'N from deep.r1 (reexport-depth)', 'info'),
        indexedAt('pkg/a.py', 1, 1, 0, 25, 'x from pkg.missing (module-not-found)'),
        indexedAt('pkg/a.py', 2, 2, 0, 19, 'y from .gone (module-not-found)'),
        indexedAt('pkg/a.py', 7, 8, 4, 24, 'T from .typed (module-not-found)'),
      ],
      skipped: {
        IMPORTS: {
          // pkg/r.py's io, pkg/a.py's numpy and typing.
          'module-not-found': 3,
          // pkg/a.py's pkg.b, and r1 .. r6.
          resolved: 7,
          'module-not-found-via-reexport': 1,
          'runtime-module': 1,
        },
      },
    });
  });
});

// Schema version 15 (ND-17, U6): a module-not-found whose package is first-party is flagged. Expected
// values from unresolved-import.ts's doc comment, by hand: @x/a and acme_core are workspace packages
// (a package.json and a pyproject.toml declare them) that resolve to no file; left-pad, requests and
// os are not.
const synthImport = (id: string, file: string, source: string, names: string[]) => ({
  id,
  type: 'IMPORT',
  data: {
    file,
    range: '1:0-1:9',
    source_text: source,
    imported_names: names,
    resolution_status: source.split(',').map(() => 'unresolved'),
    resolution_reason: source.split(',').map(() => 'module-not-found'),
    target_module: source.split(',').map(() => ''),
  },
});

describe('unresolvedImports: first-party packages (schema version 15)', () => {
  it('flags a module-not-found import of a first-party package, in TypeScript and in Python', async () => {
    const payload = await indexedPayload({
      'package.json': '{"name":"root","private":true,"workspaces":["packages/*"]}',
      'packages/a/package.json': '{"name":"@x/a","main":"dist/index.js","types":"dist/index.d.ts"}',
      'packages/a/src/index.ts': 'export const v = 1;\n',
      'packages/b/package.json':
        '{"name":"@x/b","dependencies":{"@x/a":"workspace:*","left-pad":"1"}}',
      'packages/b/src/main.ts':
        "import { v } from '@x/a';\nimport lp from 'left-pad';\nexport const w = v + lp;\n",
      'libs/core/pyproject.toml': '[project]\nname = "acme_core"\n',
      'app/pyproject.toml': '[project]\nname = "app"\ndependencies = ["acme-core", "requests"]\n',
      'app/main.py':
        'import acme_core\nfrom acme_core.models import M\nimport requests\nimport os, acme_core\n',
    });
    const outcome = unresolvedImports(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => [f.file, f.severity, f.message, f.nodeIds])).toStrictEqual([
      [
        'app/main.py',
        'warning',
        'unresolved import: acme_core (module-not-found)',
        ['file:app/main.py:IMPORT:$root:0'],
      ],
      [
        'app/main.py',
        'warning',
        'unresolved import: M from acme_core.models (module-not-found)',
        ['file:app/main.py:IMPORT:$root:1'],
      ],
      [
        'app/main.py',
        'warning',
        'unresolved import: acme_core (module-not-found)',
        ['file:app/main.py:IMPORT:$root:3'],
      ],
      [
        'packages/b/src/main.ts',
        'warning',
        'unresolved import: v from @x/a (module-not-found)',
        ['file:packages/b/src/main.ts:IMPORT:$root:0'],
      ],
    ]);
    // requests (required, external) and os (not indexed) are counted, not flagged; left-pad is external.
    expect(outcome.skipped['IMPORTS']).toStrictEqual({ 'module-not-found': 2, external: 1 });
  });

  it("an IMPORTS_PACKAGE to a PACKAGE no MANIFEST declares, or to another package than the name's own, flags nothing", () => {
    const payload: GraphPayload = {
      seq: 0,
      nodes: [
        { id: MOD('w/m.py'), type: 'MODULE', data: { file: 'w/m.py' } },
        synthImport('i0', 'w/m.py', 'ext', []),
        synthImport('i1', 'w/m.py', 'other,mine', []),
        { id: MOD('w/t.ts'), type: 'MODULE', data: { file: 'w/t.ts' } },
        synthImport('i2', 'w/t.ts', '@s/b/deep', ['x']),
        { id: MOD('w/s.pyi'), type: 'MODULE', data: { file: 'w/s.pyi' } },
        synthImport('i3', 'w/s.pyi', 'mine.sub', ['y']),
        { id: MOD('own/o.py'), type: 'MODULE', data: { file: 'own/o.py' } },
        synthImport('i4', 'own/o.py', 'mine', []),
        // Round two (test review): unscoped npm names, node:, and a name that died on a re-export.
        { id: MOD('w/u.ts'), type: 'MODULE', data: { file: 'w/u.ts' } },
        synthImport('i5', 'w/u.ts', 'plain/sub', ['p']),
        { id: MOD('w/v.ts'), type: 'MODULE', data: { file: 'w/v.ts' } },
        synthImport('i6', 'w/v.ts', 'dot.pkg', ['d']),
        { id: MOD('w/n.ts'), type: 'MODULE', data: { file: 'w/n.ts' } },
        synthImport('i7', 'w/n.ts', 'node:fs', ['f']),
        { id: MOD('w/r.py'), type: 'MODULE', data: { file: 'w/r.py' } },
        {
          id: 'i8',
          type: 'IMPORT',
          data: {
            file: 'w/r.py',
            range: '1:0-1:9',
            source_text: 'mine.sub',
            imported_names: ['z'],
            resolution_status: ['unresolved'],
            resolution_reason: ['module-not-found'],
            target_module: ['mine/sub.py'],
          },
        },
        { id: 'pkg:pypi/ext', type: 'PACKAGE', data: { name: 'ext' } },
        { id: 'pkg:pypi/mine', type: 'PACKAGE', data: { name: 'mine' } },
        { id: 'pkg:npm/%40s/b', type: 'PACKAGE', data: { name: '@s/b' } },
        { id: 'MF', type: 'MANIFEST', data: { root: 'z' } },
      ],
      edges: [
        { source: MOD('w/m.py'), target: 'i0', type: 'DECLARES' },
        { source: MOD('w/m.py'), target: 'i1', type: 'DECLARES' },
        { source: MOD('w/t.ts'), target: 'i2', type: 'DECLARES' },
        { source: MOD('w/s.pyi'), target: 'i3', type: 'DECLARES' },
        { source: MOD('own/o.py'), target: 'i4', type: 'DECLARES' },
        { source: MOD('w/u.ts'), target: 'i5', type: 'DECLARES' },
        { source: MOD('w/v.ts'), target: 'i6', type: 'DECLARES' },
        { source: MOD('w/n.ts'), target: 'i7', type: 'DECLARES' },
        { source: MOD('w/r.py'), target: 'i8', type: 'DECLARES' },
        { source: 'i5', target: 'pkg:npm/plain', type: 'IMPORTS_PACKAGE' },
        { source: 'i6', target: 'pkg:npm/dot.pkg', type: 'IMPORTS_PACKAGE' },
        { source: 'i7', target: 'pkg:npm/node%3Afs', type: 'IMPORTS_PACKAGE' },
        { source: 'i8', target: 'pkg:pypi/mine', type: 'IMPORTS_PACKAGE' },
        { source: 'MF', target: 'pkg:npm/plain', type: 'DECLARES_PACKAGE' },
        { source: 'MF', target: 'pkg:npm/dot.pkg', type: 'DECLARES_PACKAGE' },
        { source: 'MF', target: 'pkg:npm/node%3Afs', type: 'DECLARES_PACKAGE' },
        // A .pyi file is Python: mine.sub names pkg:pypi/mine.
        { source: 'i3', target: 'pkg:pypi/mine', type: 'IMPORTS_PACKAGE' },
        // i4 imports its own package: declared, but no IMPORTS_PACKAGE edge, so no finding.
        { source: 'i0', target: 'pkg:pypi/ext', type: 'IMPORTS_PACKAGE' },
        // i1's edge is mine's, so only its second module (mine) is flagged, never its first (other).
        { source: 'i1', target: 'pkg:pypi/mine', type: 'IMPORTS_PACKAGE' },
        { source: 'i2', target: 'pkg:npm/%40s/b', type: 'IMPORTS_PACKAGE' },
        { source: 'MF', target: 'pkg:pypi/mine', type: 'DECLARES_PACKAGE' },
        { source: 'MF', target: 'pkg:npm/%40s/b', type: 'DECLARES_PACKAGE' },
        // other is declared too, yet i1 has no edge to it: its first module stays unflagged.
        { source: 'MF', target: 'pkg:pypi/other', type: 'DECLARES_PACKAGE' },
      ],
    };
    const outcome = unresolvedImports(payload, ANALYZE_DEFAULTS);
    // ext, other, i4's mine and node:fs are counted; i8 died on a re-export.
    expect(outcome.skipped['IMPORTS']).toStrictEqual({
      'module-not-found': 4,
      'module-not-found-via-reexport': 1,
    });
    expect(outcome.findings.map((f) => [f.nodeIds[0], f.message])).toStrictEqual([
      ['i1', 'unresolved import: mine (module-not-found)'],
      ['i3', 'unresolved import: y from mine.sub (module-not-found)'],
      ['i2', 'unresolved import: x from @s/b/deep (module-not-found)'],
      ['i5', 'unresolved import: p from plain/sub (module-not-found)'],
      ['i6', 'unresolved import: d from dot.pkg (module-not-found)'],
    ]);
  });
});

// GUARD (BMO-221, decisions 376, 377 Q4): unresolved-import is unchanged — a broken MODULE-declared
// dynamic import is flagged; a METHOD-declared deferred one is not read and counts nothing.
describe('GUARD: unresolvedImports on dynamic import() (BMO-221)', () => {
  it('flags a MODULE-declared dynamic import of ./missing; ignores a METHOD-declared deferred one', () => {
    const payload: GraphPayload = {
      seq: 0,
      nodes: [
        { id: MOD('a.ts'), type: 'MODULE', data: { file: 'a.ts', range: '1:0-10:0' } },
        { id: 'file:a.ts:METHOD:load', type: 'METHOD', data: { file: 'a.ts', range: '3:0-5:1' } },
        {
          id: 'file:a.ts:IMPORT:$root:0',
          type: 'IMPORT',
          data: {
            file: 'a.ts',
            range: '1:10-1:29',
            source_text: './missing',
            imported_names: [],
            bound_names: [''],
            bound_imports: [''],
            is_type_only: false,
            is_dynamic: true,
            resolution_status: ['unresolved'],
            resolution_reason: ['module-not-found'],
            target_module: [''],
          },
        },
        {
          id: 'file:a.ts:IMPORT:load:0',
          type: 'IMPORT',
          data: {
            file: 'a.ts',
            range: '4:9-4:28',
            source_text: './missing',
            imported_names: [],
            bound_names: [''],
            bound_imports: [''],
            is_type_only: false,
            is_dynamic: true,
            is_deferred: true,
            resolution_status: ['unresolved'],
            resolution_reason: ['module-not-found'],
            target_module: [''],
          },
        },
      ],
      edges: [
        { source: MOD('a.ts'), target: 'file:a.ts:METHOD:load', type: 'DECLARES' },
        { source: MOD('a.ts'), target: 'file:a.ts:IMPORT:$root:0', type: 'DECLARES' },
        { source: 'file:a.ts:METHOD:load', target: 'file:a.ts:IMPORT:load:0', type: 'DECLARES' },
      ],
    };

    expect(unresolvedImports(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'unresolved-import',
          severity: 'warning',
          message: 'unresolved import: ./missing (module-not-found)',
          file: wp('a.ts'),
          range: { startRow: 0, startColumn: 10, endRow: 0, endColumn: 29 },
          nodeIds: ['file:a.ts:IMPORT:$root:0'],
        },
      ],
      skipped: { IMPORTS: {} },
    });
  });
});
