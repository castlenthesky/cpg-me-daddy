// verifyWritePlannerContract (C-STORE conformance_suite, the planner half): one test per named
// defect a pure WritePlanner can show without a server. Written from the contract's invariants
// (INV-3,4,5,6,7,9,10,11,22) and the archive's named defects (wildcard delete, DETACH DELETE,
// unpruned MERGE, injection, FILE.version pinned at 1, many-small, overlay-in-replace, CYPHER
// timeout=). Expected values come from the contract, never from running a planner.
//
// Assumes the planner's whole-graph needs only the confirm token (allowDropGraph is the store's
// check), that a subtree scope binds a '/'-terminated prefix (the segment-boundary test reads
// the bound string parameters), and that the orphan-symbols scope's text does not depend on its
// symbols (they are values, INV-9), so the INV-6 check can strip it from a composed statement. The
// same holds for the entries scope (sprint 72, decision 178) and its paths: a merge-filesystem with
// removals names it as its destructive scope, and the INV-6 check strips that.

import type { WorkspacePath } from '@cpg/model';
import { EDGE_TYPES, isWorkspacePath, makeNodeId, NODE_LABELS } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type {
  CypherStatement,
  DeleteScope,
  EdgeRow,
  NodeRow,
  StoreErrorCode,
  WriteOp,
  WritePlan,
  WritePlanner,
} from '../../src/contract';
import { storeErrorCode } from '../../src/error';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

/** The StoreErrorCode `fn` throws, or 'no throw' / 'not a StoreError'. */
function codeOf(fn: () => unknown): StoreErrorCode | 'no throw' | 'not a StoreError' {
  try {
    fn();
  } catch (error) {
    return storeErrorCode(error) ?? 'not a StoreError';
  }
  return 'no throw';
}

const FILE = wp('src/app/a.py');
const scoped = (path: WorkspacePath, kind: string, name: string): string =>
  makeNodeId({ form: 'scoped', path, kind, scope: [name] });
const MODULE_ID = scoped(FILE, 'MODULE', '$root');
const METHOD_ID = scoped(FILE, 'METHOD', 'f');
const CALL_ID = makeNodeId({ form: 'scoped', path: FILE, kind: 'CALL', scope: ['f'], ordinal: 0 });

function codeRow(
  label: NodeRow['label'],
  key: string,
  extra: Record<string, unknown> = {},
): NodeRow {
  return { label, key, properties: { file: FILE, revision_id: 'r1', ...extra } };
}

function edgeRow(
  type: EdgeRow['type'],
  fromLabel: EdgeRow['fromLabel'],
  fromKey: string,
  toLabel: EdgeRow['toLabel'],
  toKey: string,
  properties: Record<string, unknown> = {},
): EdgeRow {
  return { type, fromLabel, fromKey, toLabel, toKey, properties };
}

// C-STORE INV-30 (BMO-186): the extraction build every replace-file op carries, a non-empty string.
const BUILD = 'build-1';

/** A replace-file touching every write shape: CREATE, MERGE (SYMBOL, TAG), FILE row, edge shapes. */
function replaceOp(
  nodes: readonly NodeRow[] = [],
  edges: readonly EdgeRow[] = [],
): Extract<WriteOp, { kind: 'replace-file' }> {
  return {
    kind: 'replace-file',
    file: FILE,
    seq: 3,
    revision_id: 'r1',
    build: BUILD,
    nodes: [
      codeRow('MODULE', MODULE_ID, { name: 'a' }),
      codeRow('METHOD', METHOD_ID, { name: 'f' }),
      codeRow('CALL', CALL_ID, { name: 'g' }),
      { label: 'SYMBOL', key: 'app.a.f', properties: { fqn: 'app.a.f', kind: 'function' } },
      { label: 'TAG', key: 'needs_triage', properties: { name: 'needs_triage' } },
      { label: 'FILE', key: FILE, properties: { interface_hash: 'h1', loc: 3 } },
      ...nodes,
    ],
    edges: [
      edgeRow('DECLARES', 'MODULE', MODULE_ID, 'METHOD', METHOD_ID),
      edgeRow('DEFINES', 'METHOD', METHOD_ID, 'SYMBOL', 'app.a.f'),
      edgeRow('CALLS', 'CALL', CALL_ID, 'SYMBOL', 'lib.g', { status: 'resolved' }),
      edgeRow('SOURCE_FILE', 'MODULE', MODULE_ID, 'FILE', FILE),
      edgeRow('TAGGED_BY', 'SYMBOL', 'app.a.f', 'TAG', 'needs_triage'),
      edgeRow('ALIAS_OF', 'SYMBOL', 'app.a.f', 'SYMBOL', 'lib.g'),
      ...edges,
    ],
  };
}

const DELETE_OP: WriteOp = { kind: 'delete-file', file: FILE, seq: 4 };

const FS_OP: WriteOp = {
  kind: 'merge-filesystem',
  directories: [
    { label: 'DIRECTORY', key: '.', properties: { path: '.', name: '.' } },
    { label: 'DIRECTORY', key: 'src', properties: { path: 'src', name: 'src', status: null } },
  ],
  files: [
    {
      label: 'FILE',
      key: 'src/b.py',
      properties: { path: 'src/b.py', name: 'b.py', language: undefined, content_hash: 'c' },
    },
  ],
  links: [
    edgeRow('HAS_ENTRY', 'DIRECTORY', '.', 'DIRECTORY', 'src'),
    edgeRow('HAS_ENTRY', 'DIRECTORY', 'src', 'FILE', 'src/b.py'),
  ],
  moves: [],
  removals: [],
};

/** Sprint 72 (decision 178): removals (a repeat kept) beside adds, well inside one chunk. */
const REMOVALS: readonly WorkspacePath[] = [wp('src/old.py'), wp('lib'), wp('src/old.py')];
const FS_REMOVE_OP: WriteOp = {
  kind: 'merge-filesystem',
  directories: [{ label: 'DIRECTORY', key: 'lib', properties: { path: 'lib', name: 'lib' } }],
  files: [{ label: 'FILE', key: 'lib/c.py', properties: { path: 'lib/c.py', name: null } }],
  links: [edgeRow('HAS_ENTRY', 'DIRECTORY', 'lib', 'FILE', 'lib/c.py', { note: null })],
  moves: [],
  removals: REMOVALS,
};

const SINGLETON_OP: WriteOp = {
  kind: 'merge-singleton',
  metadata: { schema_version: 3, engine_version: null, overlays: [] },
};

// Controller decision 264 (sprint 89b, C-STORE INV-27): mark-stale, two files in op order.
const MARK_OP: WriteOp = {
  kind: 'mark-stale',
  seq: 9,
  files: [
    { file: wp('src/app/c.py'), stale_reason: 'file:src/app/b.py, file:tsconfig.json' },
    { file: FILE, stale_reason: 'file:src/app/b.py' },
  ],
};
/** A one-file mark-stale, its fields as given (ill-typed on purpose). */
const markOne = (file: unknown, stale_reason: unknown, seq: unknown = 9): unknown => ({
  kind: 'mark-stale',
  seq,
  files: [{ file, stale_reason }],
});
const ALL_OPS: readonly WriteOp[] = [
  replaceOp(),
  DELETE_OP,
  FS_OP,
  FS_REMOVE_OP,
  SINGLETON_OP,
  MARK_OP,
];

const VALID_SCOPES: readonly DeleteScope[] = [
  { kind: 'file', file: FILE },
  { kind: 'subtree', directory: wp('src/app') },
  { kind: 'whole-graph', confirm: 'I_AM_DROPPING_THE_ENTIRE_GRAPH', reason: 'contract test' },
  { kind: 'orphan-symbols', symbols: ['app.a.f'] },
  { kind: 'entries', paths: [wp('src/app'), FILE] },
];

/** INV-25: the sweep a replace-file or delete-file composes after its file scope (decision 176). */
const sweepScope = (symbols: readonly string[]): DeleteScope => ({
  kind: 'orphan-symbols',
  symbols,
});

function everyStatement(planner: WritePlanner): CypherStatement[] {
  return [
    ...ALL_OPS.flatMap((op) => planner.plan(op).statements),
    ...VALID_SCOPES.map((scope) => planner.planScopeDelete(scope)),
  ];
}

/** Every leaf of a params tree (arrays and plain objects walked), with its key path. */
function leaves(value: unknown, path = '$'): { path: string; value: unknown }[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => leaves(v, `${path}[${String(i)}]`));
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([k, v]) => leaves(v, `${path}.${k}`));
  }
  return [{ path, value }];
}

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]);
  }
  return [];
}

/** The statement text minus the plan's own scope delete and, after a file scope, its sweep. */
function withoutScopeDelete(planner: WritePlanner, plan: WritePlan, cypher: string): string {
  if (plan.destructive === undefined) return cypher;
  const sanctioned = [
    plan.destructive,
    ...(plan.destructive.kind === 'file' ? [sweepScope([])] : []),
  ];
  return sanctioned.reduce(
    (text, scope) => text.split(planner.planScopeDelete(scope).cypher).join(' '),
    cypher,
  );
}

const occurrences = (text: string, needle: string): number => text.split(needle).length - 1;

const ADVERSARIAL = [
  "x'}) DETACH DELETE n //",
  '`evil` label',
  '"}) MATCH (m) DELETE m',
  '$file',
  'line\nCALL db.drop()',
] as const;

/** Distinctive fragments of ADVERSARIAL that no sane planner text contains. */
const ADVERSARIAL_MARKERS = ["x'})", '`evil`', '"})', 'line\n', 'db.drop'] as const;

export function verifyWritePlannerContract(name: string, makePlanner: () => WritePlanner): void {
  describe(`WritePlanner contract: ${name}`, () => {
    describe('wildcard delete (L-02; fixed twice in the archive)', () => {
      it('the file scope is exactly MATCH (n:CPG {file:$file}) DELETE n with $file bound', () => {
        const stmt = makePlanner().planScopeDelete({ kind: 'file', file: FILE });
        expect(stmt.cypher.replaceAll(/\s+/g, '')).toBe('MATCH(n:CPG{file:$file})DELETEn');
        expect(stmt.params).toEqual({ file: FILE });
        expect(stmt.readOnly).toBe(false);
      });

      it('refuses an unbound, empty, root or malformed scope with UNSAFE_DELETE_REFUSED', () => {
        const planner = makePlanner();
        const bad: unknown[] = [
          { kind: 'file', file: '' },
          { kind: 'file', file: '.' },
          { kind: 'file', file: undefined },
          { kind: 'file', file: '/etc/passwd' },
          { kind: 'file', file: 'src/../x.py' },
          { kind: 'subtree', directory: '.' },
          { kind: 'subtree', directory: '' },
          { kind: 'subtree', directory: 'src/' },
          { kind: 'whole-graph', reason: 'no token' },
          { kind: 'whole-graph', confirm: 'yes', reason: 'wrong token' },
          { kind: 'orphan-symbols' },
          { kind: 'orphan-symbols', symbols: 'app.a.f' },
          { kind: 'orphan-symbols', symbols: ['app.a.f', 7] },
          { kind: 'entries' },
          { kind: 'entries', paths: [] },
          { kind: 'entries', paths: 'src' },
          { kind: 'entries', paths: ['.'] },
          { kind: 'entries', paths: ['src', '.'] },
          { kind: 'entries', paths: ['src', ''] },
          { kind: 'entries', paths: ['src/'] },
          { kind: 'entries', paths: ['src/../x.py'] },
          { kind: 'entries', paths: ['src', 7] },
          { kind: 'everything' },
          undefined,
        ];
        for (const scope of bad) {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- deliberately ill-typed input.
          expect(codeOf(() => planner.planScopeDelete(scope as DeleteScope))).toBe(
            'UNSAFE_DELETE_REFUSED',
          );
        }
      });

      it('a subtree scope matches on a segment boundary: app never matches application', () => {
        const stmt = makePlanner().planScopeDelete({ kind: 'subtree', directory: wp('app') });
        const bound = leaves(stmt.params)
          .map((leaf) => leaf.value)
          .filter((v): v is string => typeof v === 'string');
        expect(bound.length).toBeGreaterThan(0);
        expect(bound.some((v) => 'app/x.py'.startsWith(v))).toBe(true);
        expect(bound.some((v) => 'application/x.py'.startsWith(v))).toBe(false);
      });

      it('whole-graph is planned only with the literal confirm token (INV-7)', () => {
        const stmt = makePlanner().planScopeDelete({
          kind: 'whole-graph',
          confirm: 'I_AM_DROPPING_THE_ENTIRE_GRAPH',
          reason: 'rebuild',
        });
        expect(stmt.cypher).toMatch(/\bDELETE\b/);
      });
    });

    it('DETACH DELETE appears in no statement of any op or scope (INV-5)', () => {
      for (const stmt of everyStatement(makePlanner())) {
        expect(stmt.cypher).not.toMatch(/DETACH/i);
      }
    });

    it('the token DELETE appears only inside planScopeDelete output (INV-6)', () => {
      const planner = makePlanner();
      for (const op of ALL_OPS) {
        const plan = planner.plan(op);
        for (const stmt of plan.statements) {
          expect(withoutScopeDelete(planner, plan, stmt.cypher)).not.toMatch(/\bDELETE\b/i);
        }
      }
    });

    it('replace-file and delete-file compose the sweep once, after the file scope and every write, binding the SYMBOL rows (INV-6, INV-25)', () => {
      const planner = makePlanner();
      const fileScope = planner.planScopeDelete({ kind: 'file', file: FILE }).cypher;
      const op = replaceOp([{ label: 'SYMBOL', key: 'lib.g', properties: { fqn: 'lib.g' } }]);
      // [op, the sweep's symbols, whether the op has write clauses]
      const cases: readonly (readonly [WriteOp, readonly string[], boolean])[] = [
        [op, ['app.a.f', 'lib.g'], true],
        [DELETE_OP, [], false],
      ];
      expect(planner.planScopeDelete(sweepScope(['x'])).cypher).toBe(
        planner.planScopeDelete(sweepScope([])).cypher,
      );
      for (const [each, symbols, writes] of cases) {
        const [stmt] = planner.plan(each).statements;
        const sweep = planner.planScopeDelete(sweepScope(symbols));
        const text = stmt?.cypher ?? '';
        expect([occurrences(text, fileScope), occurrences(text, sweep.cypher)]).toEqual([1, 1]);
        expect(text.indexOf(fileScope)).toBeLessThan(text.indexOf(sweep.cypher));
        // Round two (review): the symbols reach a parameter, and the sweep follows every write clause.
        expect(Object.values(sweep.params)).toContainEqual(symbols);
        expect(stmt?.params).toMatchObject(sweep.params);
        // BMO-158 (decision 196): the sweep CREATEs its own transient anchor, so the write clauses
        // are read off the text outside it: some between the file scope and the sweep exactly when
        // the op writes, none after the sweep.
        const sweepAt = text.indexOf(sweep.cypher);
        const writeClause = /\b(CREATE|MERGE)\b/;
        expect(writeClause.test(text.slice(text.indexOf(fileScope), sweepAt))).toBe(writes);
        // Round two (review 1.8): nothing is written before the guard and the file scope.
        expect(text.slice(0, text.indexOf(fileScope))).not.toMatch(writeClause);
        expect(text.slice(sweepAt + sweep.cypher.length)).not.toMatch(writeClause);
      }
    });

    it('replace-file and delete-file plan the file scope as destructive; the merges none', () => {
      const planner = makePlanner();
      expect(planner.plan(replaceOp()).destructive).toEqual({ kind: 'file', file: FILE });
      expect(planner.plan(DELETE_OP).destructive).toEqual({ kind: 'file', file: FILE });
      expect(planner.plan(FS_OP).destructive).toBeUndefined();
      expect(planner.plan(SINGLETON_OP).destructive).toBeUndefined();
      // Decision 178: removals are the entries scope, the op's paths in order, a repeat kept.
      expect(planner.plan(FS_REMOVE_OP).destructive).toEqual({ kind: 'entries', paths: REMOVALS });
    });

    it('a merge-filesystem with removals that fits one chunk is ONE statement: the entries scope, then every add (INV-6, INV-20)', () => {
      const planner = makePlanner();
      const scope = planner.planScopeDelete({ kind: 'entries', paths: REMOVALS });
      const { statements } = planner.plan(FS_REMOVE_OP);
      expect(statements).toHaveLength(1);
      const [stmt] = statements;
      const text = stmt?.cypher ?? '';
      // The removals run first, once, with the op's paths bound; nothing is written before them.
      expect(text.startsWith(scope.cypher)).toBe(true);
      expect(occurrences(text, scope.cypher)).toBe(1);
      expect(Object.values(scope.params)).toContainEqual(REMOVALS);
      expect(stmt?.params).toMatchObject(scope.params);
      // Every add (two MERGE-on-path clauses and the HAS_ENTRY link) follows the scope.
      const tail = text.slice(scope.cypher.length);
      expect(occurrences(tail, 'MERGE ')).toBe(3);
      expect(occurrences(text, 'MERGE ')).toBe(3);
      // Ops without removals keep their plan: destructive undefined, no scope text.
      expect(planner.plan(FS_OP).statements.some((s) => s.cypher.includes(scope.cypher))).toBe(
        false,
      );
    });

    it('replace-file and delete-file are exactly ONE statement, every shape at once (INV-3)', () => {
      const planner = makePlanner();
      const many = replaceOp(
        [
          codeRow('TYPE_DECL', scoped(FILE, 'TYPE_DECL', 'C')),
          codeRow('PARAM', scoped(FILE, 'PARAM', 'p')),
          codeRow('MEMBER', scoped(FILE, 'MEMBER', 'm')),
          codeRow('IMPORT', scoped(FILE, 'IMPORT', 'i')),
          codeRow('UNKNOWN', scoped(FILE, 'UNKNOWN', 'u')),
        ],
        [edgeRow('INHERITS_FROM', 'TYPE_DECL', scoped(FILE, 'TYPE_DECL', 'C'), 'SYMBOL', 'lib.B')],
      );
      expect(planner.plan(many).statements).toHaveLength(1);
      expect(planner.plan(DELETE_OP).statements).toHaveLength(1);
    });

    // L2d (controller decision 256, owner decision 229(b)): the default is 40,000, measured on cpg-test
    // (a 40,008-row replace in 474 ms, 63x under the 30,000 ms TIMEOUT_DEFAULT; 06-measurements).
    it('above maxRowsPerStatement (default 40000) replace-file throws CAPACITY, never chunks (INV-4)', () => {
      const rows = Array.from({ length: 40_001 }, (_, i) =>
        codeRow('METHOD', scoped(FILE, 'METHOD', `m${String(i)}`)),
      );
      const op: WriteOp = {
        kind: 'replace-file',
        file: FILE,
        seq: 1,
        revision_id: 'r',
        build: BUILD,
        nodes: rows,
        edges: [],
      };
      expect(codeOf(() => makePlanner().plan(op))).toBe('CAPACITY');
      const atLimit: WriteOp = { ...op, nodes: rows.slice(0, 40_000) };
      expect(makePlanner().plan(atLimit).statements).toHaveLength(1);
    });

    it('unpruned MERGE: no null or undefined reaches any parameter (INV-11)', () => {
      const planner = makePlanner();
      const op = replaceOp(
        [
          {
            label: 'SYMBOL',
            key: 'lib.g',
            properties: { fqn: 'lib.g', kind: null, doc: undefined },
          },
        ],
        [edgeRow('DEFINES', 'MODULE', MODULE_ID, 'SYMBOL', 'lib.g', { note: null })],
      );
      const ops: WriteOp[] = [op, FS_OP, FS_REMOVE_OP, SINGLETON_OP, MARK_OP];
      for (const each of ops) {
        for (const stmt of planner.plan(each).statements) {
          // Sprint 89p and L5f (C-STORE INV-11's two exceptions, INV-26; decision 328e): the
          // statement's own $error_reason and $syntax_error are null when the write removes
          // FILE.error_reason or FILE.syntax_error. No row value is, and no other path.
          const nullish = leaves(stmt.params).filter(
            (l) =>
              (l.value === null || l.value === undefined) &&
              l.path !== '$.error_reason' &&
              l.path !== '$.syntax_error',
          );
          expect(nullish).toEqual([]);
        }
      }
    });

    it('FILE.version is a read-modify-write bump, never pinned (MERGE+SET at 1)', () => {
      const op = replaceOp();
      const withVersion: WriteOp = {
        ...op,
        nodes: op.nodes.map((row) =>
          row.label === 'FILE' ? { ...row, properties: { ...row.properties, version: 1 } } : row,
        ),
      };
      for (const each of [op, withVersion]) {
        const [stmt] = makePlanner().plan(each).statements;
        expect(stmt?.cypher).toMatch(
          /\.version\s*=\s*coalesce\(\s*\w+\.version\s*,\s*0\s*\)\s*\+\s*1/,
        );
        expect(keysOf(stmt?.params)).not.toContain('version');
      }
    });

    describe('injection (INV-9, L-09)', () => {
      it('adversarial values in keys, properties, paths and metadata never reach cypher text', () => {
        const planner = makePlanner();
        const evilFile = wp("src/x'}) DETACH DELETE n -- `b`.py");
        const evilModule = scoped(evilFile, 'MODULE', '$root');
        const props = Object.fromEntries(ADVERSARIAL.map((v, i) => [`p${String(i)}`, v]));
        const ops: WriteOp[] = [
          {
            kind: 'replace-file',
            file: evilFile,
            seq: 1,
            revision_id: ADVERSARIAL[0],
            // C-STORE INV-30 (BMO-186): the op's build is a value too.
            build: ADVERSARIAL[2],
            nodes: [
              {
                label: 'MODULE',
                key: evilModule,
                properties: { file: evilFile, ...props, 'k`}) DELETE n //': 1 },
              },
              ...ADVERSARIAL.map((fqn): NodeRow => ({
                label: 'SYMBOL',
                key: fqn,
                properties: { fqn, ...props },
              })),
              { label: 'TAG', key: ADVERSARIAL[1], properties: { name: ADVERSARIAL[1] } },
            ],
            edges: ADVERSARIAL.map((fqn) =>
              edgeRow('DEFINES', 'MODULE', evilModule, 'SYMBOL', fqn, props),
            ),
          },
          { kind: 'delete-file', file: evilFile, seq: 2 },
          {
            kind: 'merge-filesystem',
            directories: [
              { label: 'DIRECTORY', key: 'src', properties: { path: 'src', ...props } },
            ],
            files: [{ label: 'FILE', key: evilFile, properties: { path: evilFile, ...props } }],
            links: [edgeRow('HAS_ENTRY', 'DIRECTORY', 'src', 'FILE', evilFile, props)],
            moves: [],
            removals: [evilFile],
          },
          { kind: 'merge-singleton', metadata: { ...props, 'k`}) DELETE n //': ADVERSARIAL[0] } },
          // Decision 264: a mark-stale's paths and reasons are values too.
          {
            kind: 'mark-stale',
            seq: 3,
            files: [
              { file: evilFile, stale_reason: ADVERSARIAL[0] },
              { file: wp('src/a.py'), stale_reason: ADVERSARIAL[4] },
            ],
          },
        ];
        for (const op of ops) {
          const plan = planner.plan(op);
          const bound = new Set(leaves(plan.statements.map((s) => s.params)).map((l) => l.value));
          for (const stmt of plan.statements) {
            for (const marker of [...ADVERSARIAL_MARKERS, 'k`})', '-- `b`']) {
              expect(stmt.cypher).not.toContain(marker);
            }
          }
          // The values travelled as parameters instead.
          expect([...ADVERSARIAL, evilFile].some((v) => bound.has(v))).toBe(true);
        }
        const scope = planner.planScopeDelete({ kind: 'file', file: evilFile });
        expect(scope.cypher).not.toContain("x'})");
        expect(scope.params).toEqual({ file: evilFile });
      });

      it('a label or edge type outside the schema allowlist is STRUCTURAL_TOKEN_REJECTED', () => {
        const planner = makePlanner();
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- deliberately ill-typed input.
        const evilLabel = 'METHOD) DETACH DELETE n //' as NodeRow['label'];
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- deliberately ill-typed input.
        const evilType = 'CALLS]->() DELETE n //' as EdgeRow['type'];
        expect(
          codeOf(() => planner.plan(replaceOp([{ label: evilLabel, key: 'k', properties: {} }]))),
        ).toBe('STRUCTURAL_TOKEN_REJECTED');
        expect(
          codeOf(() =>
            planner.plan(
              replaceOp([], [edgeRow(evilType, 'MODULE', MODULE_ID, 'SYMBOL', 'lib.g')]),
            ),
          ),
        ).toBe('STRUCTURAL_TOKEN_REJECTED');
        expect(planner.allowedLabels).toEqual(NODE_LABELS.map((s) => s.label));
        expect(planner.allowedEdgeTypes).toEqual(EDGE_TYPES.map((s) => s.type));
      });
    });

    it('overlay-in-replace: an overlay row or edge in plan() is OWNERSHIP_VIOLATION (INV-10)', () => {
      const planner = makePlanner();
      const community: NodeRow = { label: 'COMMUNITY', key: 'c1', properties: { id: 'c1' } };
      expect(codeOf(() => planner.plan(replaceOp([community])))).toBe('OWNERSHIP_VIOLATION');
      expect(
        codeOf(() =>
          planner.plan(
            replaceOp([], [edgeRow('MEMBER_OF', 'METHOD', METHOD_ID, 'COMMUNITY', 'c1')]),
          ),
        ),
      ).toBe('OWNERSHIP_VIOLATION');
    });

    it('CYPHER timeout= appears nowhere; every statement carries timeoutMs, writes are not readOnly (INV-18)', () => {
      for (const stmt of everyStatement(makePlanner())) {
        expect(stmt.cypher).not.toMatch(/CYPHER\s+timeout/i);
        expect(stmt.cypher).not.toMatch(/timeout\s*=/i);
        expect(Number.isSafeInteger(stmt.timeoutMs) && stmt.timeoutMs > 0).toBe(true);
        expect(stmt.readOnly).toBe(false);
      }
    });

    it('edge endpoints match on :CPG{id} or a declared key with a WITH barrier between MATCHes (INV-22)', () => {
      const planner = makePlanner();
      const coLabelled = NODE_LABELS.filter((s) => s.cpgCoLabel).map((s) => s.label);
      for (const op of [replaceOp(), FS_OP, FS_REMOVE_OP]) {
        const plan = planner.plan(op);
        for (const stmt of plan.statements) {
          // Sprint 89e (C-STORE INV-28): the write_seq advance matches the META_DATA singleton by
          // its label, which has no key; it is no edge endpoint, and the one keyless MATCH allowed.
          const text = withoutScopeDelete(planner, plan, stmt.cypher).replaceAll(
            'OPTIONAL MATCH (_meta:META_DATA) ',
            '',
          );
          // A MATCH pattern names a property map (no bare label scan) ...
          expect(text).not.toMatch(/MATCH\s*\(\w*:\w+\)/);
          // ... never a co-labelled kind label (those match on :CPG {id}) ...
          for (const label of coLabelled) {
            expect(text).not.toMatch(new RegExp(`MATCH\\s*\\(\\w*:${label}\\b`));
          }
          // ... and two MATCHes are never adjacent.
          expect(text).not.toMatch(/MATCH\s*\([^)]*\)\s*MATCH/);
        }
      }
    });

    it('mark-stale is exactly ONE statement, not destructive, binding seq and its files in op order (INV-3, INV-27)', () => {
      const plan = makePlanner().plan(MARK_OP);
      expect(plan.statements).toHaveLength(1);
      expect(plan.destructive).toBeUndefined();
      expect(plan.statements[0]?.params).toEqual({
        seq: 9,
        files: [
          { file: 'src/app/c.py', stale_reason: 'file:src/app/b.py, file:tsconfig.json' },
          { file: FILE, stale_reason: 'file:src/app/b.py' },
        ],
      });
      expect(plan.statements[0]?.readOnly).toBe(false);
    });

    it('mark-stale refuses a bad seq, a bad, root or repeated path and a reason that is not a non-empty string, with WRITE_SHAPE_VIOLATION (INV-27)', () => {
      const planner = makePlanner();
      const one = markOne;
      const bad: unknown[] = [
        one('src/a.py', 'r', -1),
        one('src/a.py', 'r', 1.5),
        one('src/a.py', 'r', '9'),
        one('.', 'r'),
        one('', 'r'),
        one('/etc/passwd', 'r'),
        one('src/../x.py', 'r'),
        one('src/a.py', ''),
        one('src/a.py', 7),
        one('src/a.py', undefined),
        {
          kind: 'mark-stale',
          seq: 9,
          files: [
            { file: 'src/a.py', stale_reason: 'r' },
            { file: 'src/a.py', stale_reason: 's' },
          ],
        },
      ];
      for (const op of bad) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- deliberately ill-typed input.
        expect(codeOf(() => planner.plan(op as WriteOp))).toBe('WRITE_SHAPE_VIOLATION');
      }
      // The control: the same shape with good values plans.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- built by the same helper.
      expect(codeOf(() => planner.plan(one('src/a.py', 'r') as WriteOp))).toBe('no throw');
    });

    it('plan() leaves the op untouched', () => {
      const op = replaceOp(
        [{ label: 'SYMBOL', key: 'lib.g', properties: { fqn: 'lib.g', kind: null } }],
        [],
      );
      const before = structuredClone(op);
      makePlanner().plan(op);
      expect(op).toEqual(before);
    });
  });
}
