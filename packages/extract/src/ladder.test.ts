// Every Python file in fixtures/ladder, and in extract's own fixtures (test/fixtures/pass-a and
// test/fixtures/pass-b, in the ladder's format), parsed by the real wasm grammar and extracted. The
// expected lines were written by hand from the source (ladder README), so this checks extract against an
// answer it did not produce:
// - precision: everything extract emits is a fact of its rung, with the listed properties; a SYMBOL is
//   a DEFINES target or a CALLS target (a builtin's, I11);
// - recall at the Pass A tier (U6a.2-3): every MODULE, TYPE_DECL, METHOD, PARAM, MEMBER and UNKNOWN
//   line of a .py file and every DECLARES, HAS_PARAM and DEFINES between them is emitted;
// - recall at the Pass B tier (U6a.2-4a): every CALL, IN_SCOPE and REACHING_DEF line, and every CALLS
//   line extract can know (I11: from a CALL with no receiver, to this file's SYMBOL or a builtin);
// - recall of Pass B's imports (BMO-134): every IMPORT line and every DECLARES to one, the node half of
//   rungs 06 and 07 (their IMPORTS lines are the resolver's, U6c);
// - the whole code tier of rung 01, rung 04 and both fixtures (SOURCE_FILE is the engine's, C-EXTRACT Q8);
// - coverage is honest both ways (I14): the rows marked `emits` are exactly what the corpus shows.
// Sprint 84 (U6b.1a, controller decision 201): the TypeScript and TSX files too (rungs 10-12, extract's
// own ts-decl fixture, fixtures/resolver/ts-layered): precision over every line, recall of every
// declaration line (Pass A's tier; their IMPORT and CALL lines are sprint 85's), ts-decl's whole code
// tier, and I14 per adapter: python's, typescript's and tsx's rows against their own files.
// Sprint 85 (U6b.1b, controller decision 203): extract's own ts-imports fixture too; recall of every
// IMPORT line of a .ts or .tsx file and its DECLARES (rung 10, ts-layered, ts-imports), and
// ts-imports' whole code tier. Their CALL lines stay sprint 88's, their IMPORTS lines the resolver's.
// Sprint 88a (U6b.2a part 1, controller decisions 224, 227): recall of every CALL and IN_SCOPE line of a
// .ts or .tsx file (rungs 10 and 11, ts-layered, ts-imports), and no CALLS edge from any of them: a
// TypeScript call's CALLS lines are the resolver's (sprint 88b), rung 11's same-file one included.
// Sprint 88a2 (U6b.2a part 2, controller decision 224(c)): recall of every REACHING_DEF line of a .ts
// or .tsx file too (ts-layered holds one, ts-imports two: forms.ts and view.tsx, the TSX grammar's).
// L2c (BMO-159, decision 231): the [cfg] section is code tier too. Precision and the whole-tier checks
// cover it; recall of every [cfg] line of a .py file (each walked METHOD's statement tier, rungs 02-09,
// 14 and both Python fixtures); no statement-tier element from a .ts or .tsx file (phase 5's).
// L3 (CPG layers phase 3): CDG joins the tier; rung 14 holds 41 CDG lines, from the sprint's ast oracle.
// L6.2b (CPG layers phase 5, decision 326d): TypeScript and TSX have the tier too: recall of every [cfg]
// line of a .ts or .tsx file (rungs 10-12 by hand; ts-decl, ts-imports and ts-layered from the
// TypeScript-compiler oracle, tools/ts-tier-oracle.mjs, checked by hand), and misrouted.ts has none.
// J1 (BMO-170 part 1, controller decision 338 and its S1 answer C1): the JavaScript files too
// (.js, .mjs, .cjs, .jsx; fixtures/resolver/js-layered, written by hand from ECMA-262, Node's module
// rules and the J1 checkpoint): every one extracts ok, broken.js with its syntaxError; js-layered is
// its files' whole code tier (its [cfg] section since loop 13 decision 589); I14 for the javascript
// adapter's rows against its own files. The TypeScript checks above stay over .ts and .tsx files.
// NET-2 (U12.2.1, loop 13 decision 630): the C# files too (rungs 15 to 17, extract's own cs-damaged): each
// one's whole code tier, and I14 for the csharp adapter's rows.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { formatRange, isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, ExtractOutcome, PropertyValue } from './contract';
import { csharpAdapter } from './csharp';
import { createExtractor } from './extractor';
import { pythonAdapter } from './python';
import { javaScriptAdapter } from './javascript';
import { tsxAdapter, typeScriptAdapter } from './typescript';

const LADDER = join(__dirname, '../../../fixtures/ladder');
const FIXTURES = join(__dirname, '../test/fixtures');
const RESOLVER = join(__dirname, '../../../fixtures/resolver');
/** Extract's own fixtures, named like rungs. */
const OWN = new Set([
  'pass-a',
  'pass-b',
  'ts-decl',
  'ts-imports',
  'ts-dynamic-import',
  'cs-damaged',
]);
/** The resolver fixtures with a declaration golden (expected.cpg), named like rungs. */
const LAYERED = new Set(['ts-layered', 'js-layered']);
/** A rung's directory: a ladder rung, one of extract's own fixtures, or a resolver fixture. */
const dirOf = (rung: string): string =>
  OWN.has(rung)
    ? join(FIXTURES, rung)
    : LAYERED.has(rung)
      ? join(RESOLVER, rung)
      : join(LADDER, rung);
const WASM_DIR = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');

const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({
  registry,
  source: {
    describe: () => WASM_DIR,
    load: async (ref) => ({
      ok: true,
      bytes: new Uint8Array(await readFile(join(WASM_DIR, ref.wasmFile))),
      origin: ref.wasmFile,
    }),
  },
});
afterAll(() => service.dispose());

/** One fact line: a node (`LABEL id k=v`) or an edge (`TYPE from -> to k=v`). */
interface Fact {
  readonly head: string;
  readonly key: string;
  readonly props: ReadonlyMap<string, string>;
}

const CODE_SECTIONS = new Set(['structural', 'symbols', 'resolution', 'cfg']);

/** The code-tier facts of one rung in `sections` (default: [structural], [symbols], [resolution], [cfg]). */
function factsOf(rung: string, sections: ReadonlySet<string> = CODE_SECTIONS): Fact[] {
  const facts: Fact[] = [];
  let section = '';
  for (const raw of readFileSync(join(dirOf(rung), 'expected.cpg'), 'utf8').split('\n')) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    const header = /^\[(\w+)\]$/.exec(line);
    if (header) section = header[1] ?? '';
    if (header || line === '' || !sections.has(section)) continue;
    const words = line.split(/\s+/);
    const isEdge = words[2] === '->';
    const rest = words.slice(isEdge ? 4 : 2).map((kv) => {
      const [name = '', ...value] = kv.split('=');
      return [name, value.join('=')] as const;
    });
    const key = isEdge ? `${words[1]} -> ${words[3]}` : (words[1] ?? '');
    facts.push({ head: words[0] ?? '', key, props: new Map(rest) });
  }
  return facts;
}

const text = (value: PropertyValue): string =>
  Array.isArray(value) ? `[${value.join(',')}]` : String(value);

/** What extract emitted, as facts: nodes with file and range, edges, and each SYMBOL as a DEFINES target. */
function emitted(file: ExtractedFile): { facts: Fact[]; symbols: string[] } {
  const facts: Fact[] = [];
  for (const n of file.nodes) {
    const props = new Map(Object.entries(n.properties).map(([k, v]) => [k, text(v)]));
    props.set('file', n.file).set('range', formatRange(n.range));
    if (n.nameRange !== undefined) props.set('name_range', formatRange(n.nameRange));
    facts.push({ head: n.label, key: n.id, props });
  }
  for (const e of file.edges) {
    const props = new Map(Object.entries(e.properties).map(([k, v]) => [k, text(v)]));
    facts.push({ head: e.type, key: `${e.from.key} -> ${e.to.key}`, props });
  }
  return { facts, symbols: file.symbols.map((s) => s.fqn) };
}

/**
 * `want` holds a fact with `got`'s head and key, and `got` agrees on every property `want` lists
 * (`null` is the absent value, ladder README).
 */
function holds(want: readonly Fact[], got: Fact): boolean {
  return want.some(
    (w) =>
      w.head === got.head &&
      w.key === got.key &&
      [...w.props].every(([k, v]) => (v === 'null' ? !got.props.has(k) : got.props.get(k) === v)),
  );
}

interface Extracted {
  readonly rung: string;
  readonly path: string;
  readonly outcome: ExtractOutcome;
  readonly again: ExtractOutcome;
}

/** A Python file, a TypeScript or TSX one, a JavaScript one or a C# one (C-PARSE I5's extensions). */
const CODE_FILE = /\.(?:py|ts|tsx|mts|cts|js|mjs|cjs|jsx|cs)$/;
const isPython = (path: string): boolean => path.endsWith('.py');
const isTsx = (path: string): boolean => path.endsWith('.tsx');
const isTypeScript = (path: string): boolean => /\.(?:ts|mts|cts)$/.test(path);
const isJavaScript = (path: string): boolean => /\.(?:js|mjs|cjs|jsx)$/.test(path);
const isCSharp = (path: string): boolean => path.endsWith('.cs');

function codeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return codeFiles(full);
    return CODE_FILE.test(entry.name) ? [full] : [];
  });
}

const RUNGS = [...readdirSync(LADDER).filter((rung) => /^\d\d-/.test(rung)), ...OWN, ...LAYERED];
const extracted: Extracted[] = [];

/** Parses `text` and extracts it, releasing the tree whatever happens. */
async function parseAndExtract(path: string, source: string): Promise<ExtractOutcome> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
  } finally {
    parsed.handle.release();
  }
}

beforeAll(async () => {
  for (const rung of RUNGS) {
    const ws = join(dirOf(rung), 'ws');
    for (const full of codeFiles(ws)) {
      const path = relative(ws, full);
      const source = readFileSync(full, 'utf8');
      const outcome = await parseAndExtract(path, source);
      const again = await parseAndExtract(path, source);
      extracted.push({ rung, path, outcome, again });
    }
  }
});

const PASS_A_LABELS = new Set(['MODULE', 'TYPE_DECL', 'METHOD', 'PARAM', 'MEMBER', 'UNKNOWN']);
const PASS_A_EDGES = new Set(['DECLARES', 'HAS_PARAM', 'DEFINES']);

/** A Pass A line of a .py file: a declaration node, or an edge between declarations (no IMPORT). */
const passATier = (w: Fact) =>
  /^file:[^ ]*\.py:/.test(w.key) &&
  (PASS_A_LABELS.has(w.head) || (PASS_A_EDGES.has(w.head) && !w.key.includes(':IMPORT:')));

/** A declaration line of a .ts or .tsx file (sprint 84): Pass A's tier, no IMPORT (sprint 85's). */
const tsTier = (w: Fact) =>
  /^file:[^ ]*\.(?:ts|tsx|mts|cts):/.test(w.key) &&
  (PASS_A_LABELS.has(w.head) || (PASS_A_EDGES.has(w.head) && !w.key.includes(':IMPORT:')));

/** A Pass B import line of a .py file (BMO-134): an IMPORT, or a DECLARES to one. */
const importTier = (w: Fact) =>
  /^file:[^ ]*\.py:/.test(w.key) &&
  (w.head === 'IMPORT' || (w.head === 'DECLARES' && w.key.includes(':IMPORT:')));

/** An import line of a .ts or .tsx file (sprint 85): an IMPORT, or a DECLARES to one. */
const tsImportTier = (w: Fact) =>
  /^file:[^ ]*\.(?:ts|tsx|mts|cts):/.test(w.key) &&
  (w.head === 'IMPORT' || (w.head === 'DECLARES' && w.key.includes(':IMPORT:')));

/** The statement tier's labels and edge types (ND-14): a rung's [cfg] section holds only these. */
const CFG_HEADS = new Set([
  'STATEMENT',
  'CONTROL_STRUCTURE',
  'RETURN',
  'METHOD_RETURN',
  'CONTAINS',
  'CFG',
  'HAS_CALL',
  'CDG',
]);

/** A statement-tier line of a .py file (L2c). */
const cfgTier = (w: Fact) => /^file:[^ ]*\.py:/.test(w.key) && CFG_HEADS.has(w.head);

/** A statement-tier line of a .ts or .tsx file (L6.2b). */
const tsCfgTier = (w: Fact) =>
  /^file:[^ ]*\.(?:ts|tsx|mts|cts):/.test(w.key) && CFG_HEADS.has(w.head);

/** A call line of a .ts or .tsx file (sprints 88a, 88a2): a CALL, an IN_SCOPE or a REACHING_DEF. */
const tsCallTier = (w: Fact) =>
  /^file:[^ ]*\.(?:ts|tsx|mts|cts):/.test(w.key) && (w.head === 'CALL' || PASS_B_EDGES.has(w.head));

const PASS_B_EDGES = new Set(['IN_SCOPE', 'REACHING_DEF']);
/** A local SYMBOL fqn's file (`` `main.py`/helper(). `` -> `main.py`); undefined for an external one. */
const fqnFile = (fqn: string): string | undefined => /^`((?:[^`]|``)*)`\//.exec(fqn)?.[1];
/** A file-owned id's file (`file:main.py:CALL:main:0` -> `main.py`). */
const idFile = (id: string): string => /^file:([^:]*):/.exec(id)?.[1] ?? '';

/**
 * A Pass B line of a .py file (U6a.2-4a): a CALL, an IN_SCOPE or REACHING_DEF edge, or a CALLS line
 * extract can know (I11): its CALL, listed in the same rung, has no receiver_text, and its target is
 * this file's SYMBOL or an external one. Rung 06/07's cross-file CALLS and rung 08's receiver call are
 * the resolvers' (U6c, U8).
 */
function passBTier(w: Fact, rungFacts: readonly Fact[]): boolean {
  if (!/^file:[^ ]*\.py:/.test(w.key)) return false;
  if (w.head === 'CALL' || PASS_B_EDGES.has(w.head)) return true;
  if (w.head !== 'CALLS') return false;
  const [from = '', to = ''] = w.key.split(' -> ');
  const call = rungFacts.find((f) => f.head === 'CALL' && f.key === from);
  const receiver = call?.props.get('receiver_text');
  if (call === undefined || (receiver !== undefined && receiver !== 'null')) return false;
  const target = fqnFile(to);
  return target === undefined || target === idFile(from);
}

/** A rung's DEFINES and CALLS targets: every SYMBOL extract may mint for it. */
const symbolTargets = (want: readonly Fact[]): Set<string> =>
  new Set(
    want
      .filter((w) => w.head === 'DEFINES' || w.head === 'CALLS')
      .map((w) => w.key.split(' -> ')[1] ?? ''),
  );

const files = () =>
  extracted.flatMap((e) => (e.outcome.kind === 'ok' ? [{ ...e, file: e.outcome.file }] : []));

/** What extract emitted for one rung's files. Round two: recall is per rung, so one rung's main.py
 * cannot stand in for another's. */
const ofRung = (rung: string): Fact[] =>
  files()
    .filter((f) => f.rung === rung)
    .flatMap(({ file }) => emitted(file).facts);

describe('fixtures/ladder through the real grammar and extract', () => {
  it('extracts every Python file of rungs 01-09, 13, 14 and both fixtures ok, syntax errors included', () => {
    const python = extracted.filter((e) => isPython(e.path));
    expect(python.map((e) => `${e.rung}/${e.path} ${e.outcome.kind}`)).toEqual(
      expect.arrayContaining([
        '01-empty-module/main.py ok',
        '04-local-call/main.py ok',
        '09-syntax-error/main.py ok',
        'pass-a/broken.py ok',
        'pass-a/decl.py ok',
        'pass-b/calls.py ok',
        '13-inherits/base.py ok',
        '13-inherits/main.py ok',
        '14-control-flow/main.py ok',
      ]),
    );
    expect(python.length).toBe(18);
    expect(python.filter((e) => e.outcome.kind !== 'ok')).toEqual([]);
  });

  it('extracts every TypeScript and TSX file ok, syntax errors and a misrouted JSX file included', () => {
    const typescript = extracted.filter((e) => isTypeScript(e.path) || isTsx(e.path));
    expect(typescript.map((e) => `${e.rung}/${e.path} ${e.outcome.kind}`).toSorted()).toEqual([
      '10-ts-import/main.ts ok',
      '10-ts-import/util.ts ok',
      '11-ts-receiver-call/main.ts ok',
      '12-tsx-routing/misrouted.ts ok',
      '12-tsx-routing/view.tsx ok',
      'ts-decl/broken.ts ok',
      'ts-decl/types.ts ok',
      'ts-decl/widget.tsx ok',
      'ts-dynamic-import/a.ts ok',
      'ts-dynamic-import/b.ts ok',
      'ts-imports/forms.ts ok',
      'ts-imports/view.tsx ok',
      'ts-layered/src/api/routes.ts ok',
      'ts-layered/src/config.ts ok',
      'ts-layered/src/database/db.ts ok',
      'ts-layered/src/main.ts ok',
      'ts-layered/src/services/item_service.ts ok',
      'ts-layered/src/services/limits.ts ok',
    ]);
  });

  it('extracts every JavaScript file ok (J1): .js, .mjs, .cjs and .jsx; broken.js carries its syntaxError', () => {
    const javascript = extracted.filter((e) => isJavaScript(e.path));
    expect(
      javascript.map(
        (e) =>
          `${e.rung}/${e.path} ${e.outcome.kind === 'ok' ? (e.outcome.file.syntaxError ?? 'ok') : e.outcome.kind}`,
      ),
    ).toEqual(
      expect.arrayContaining([
        'js-layered/src/api/routes.mjs ok',
        'js-layered/src/broken.js 5:0 error',
        'js-layered/src/database/db.js ok',
        'js-layered/src/main.mjs ok',
        'js-layered/src/services/item_service.cjs ok',
        'js-layered/src/services/polyfill.cjs ok',
        'js-layered/src/view.jsx ok',
      ]),
    );
    expect(javascript.length).toBe(7);
  });

  it('extracts every C# file ok (NET-2); Broken.cs carries its syntaxError', () => {
    const csharp = extracted.filter((e) => isCSharp(e.path));
    expect(
      csharp.map(
        (e) =>
          `${e.rung}/${e.path} ${e.outcome.kind === 'ok' ? (e.outcome.file.syntaxError ?? 'ok') : e.outcome.kind}`,
      ),
    ).toEqual([
      '15-cs-types/Legacy.cs ok',
      '15-cs-types/Shapes.cs ok',
      '16-cs-members/Money.cs ok',
      '17-cs-functions/Counter.cs ok',
      '17-cs-functions/Main.cs ok',
      'cs-damaged/Broken.cs 5:4 error',
    ]);
  });

  // Decision 328c (L5f): misrouted.ts stays damaged. The typescript grammar reads `<div>` as a type
  // assertion and `/div>;` as a regex missing its closing `/`, an anonymous MISSING whose smallest
  // named holder is the `regex` at 1:17 (shape guarded in syntax-error.test.ts): `2:17 missing-token`.
  // The golden's [parse] line says hasError=true; view.tsx parses clean and has none.
  it('12-tsx-routing: misrouted.ts carries syntaxError 2:17 missing-token, view.tsx none (decision 328c)', () => {
    const golden = readFileSync(join(dirOf('12-tsx-routing'), 'expected.cpg'), 'utf8');
    expect(golden).toContain('PARSE misrouted.ts language=typescript root=program hasError=true');
    expect(golden).toContain('PARSE view.tsx language=tsx root=program hasError=false');
    const rung = extracted.filter((e) => e.rung === '12-tsx-routing');
    expect(
      rung
        .map((e) => [
          e.path,
          e.outcome.kind === 'failed' ? 'failed' : (e.outcome.file.syntaxError ?? null),
        ])
        .toSorted(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
    ).toEqual([
      ['misrouted.ts', '2:17 missing-token'],
      ['view.tsx', null],
    ]);
  });

  it('emits nothing its rung does not hold (precision)', () => {
    const problems = files().flatMap(({ rung, path, file }) => {
      const want = factsOf(rung);
      const { facts, symbols } = emitted(file);
      const targets = symbolTargets(want);
      return [
        ...facts.filter((f) => !holds(want, f)).map((f) => `${rung}/${path}: ${f.head} ${f.key}`),
        ...symbols.filter((s) => !targets.has(s)).map((s) => `${rung}/${path}: SYMBOL ${s}`),
      ];
    });
    expect(problems).toEqual([]);
  });

  it('emits every Pass A line of a .py file, with its listed properties (recall at this tier)', () => {
    const wanted = RUNGS.flatMap((rung) =>
      factsOf(rung)
        .filter(passATier)
        .map((w) => ({ rung, w })),
    );
    const missing = wanted.filter(({ rung, w }) => !ofRung(rung).some((g) => holds([w], g)));
    expect(missing.map(({ rung, w }) => `${rung}: ${w.head} ${w.key}`)).toEqual([]);
    // Counted in the expected files: rungs 01-09 hold 2+5+9+8+15+10+14+13+5, rung 13 13 (5 nodes,
    // 3 DECLARES, 5 DEFINES), the Pass A fixture 91 (82, plus sprint 61's two tuple-target MEMBERs,
    // their DECLARES and DEFINES: decision 137; plus the nested METHOD greet.inner, its DECLARES and
    // DEFINES: controller decision 193 (4)), the Pass B fixture 51 (20 nodes, 11 DECLARES, 8
    // HAS_PARAM, 12 DEFINES: trace.wrapper is decision 193 (4)'s). L2c: rung 14 17 (MODULE, 3 METHOD,
    // 3 PARAM, 3 DECLARES, 3 HAS_PARAM, 4 DEFINES). Decision 288: rung 06's load adds its METHOD, DECLARES
    // and DEFINES.
    expect(wanted.filter(({ rung }) => !OWN.has(rung)).length).toBe(114);
    expect(wanted.filter(({ rung }) => rung === 'pass-a').length).toBe(91);
    expect(wanted.filter(({ rung }) => rung === 'pass-b').length).toBe(51);
    expect(wanted.length).toBe(256);
  });

  it('emits every declaration line of a .ts or .tsx file, with its listed properties (sprint 84)', () => {
    const wanted = RUNGS.flatMap((rung) =>
      factsOf(rung)
        .filter(tsTier)
        .map((w) => ({ rung, w })),
    );
    const missing = wanted.filter(({ rung, w }) => !ofRung(rung).some((g) => holds([w], g)));
    expect(missing.map(({ rung, w }) => `${rung}: ${w.head} ${w.key}`)).toEqual([]);
    // Counted in the expected files: rung 10 holds 4 nodes, 2 DECLARES and 4 DEFINES (its DECLARES to
    // an IMPORT is sprint 85's); rung 11 4 nodes, 3 DECLARES, 4 DEFINES; rung 12 4 nodes, 2 DECLARES,
    // 4 DEFINES; ts-decl 18 nodes, 9 DECLARES, 5 HAS_PARAM, 11 DEFINES; ts-layered 33 nodes,
    // 18 DECLARES, 10 HAS_PARAM, 23 DEFINES (sprint 86 adds config.ts's MODULE and its DEFINES).
    // Sprint 85: ts-imports 6 nodes (2 MODULEs, 2 METHODs, 2 PARAMs), 2 DECLARES, 2 HAS_PARAM,
    // 4 DEFINES; L6.2b adds pick and Maybe (2 METHODs, 2 PARAMs, 2 DECLARES, 2 HAS_PARAM, 2 DEFINES:
    // 24). Sprint 86c (decision 211): ts-decl's types.ts 20 nodes, 17 DECLARES, 2 HAS_PARAM,
    // 18 DEFINES; ts-layered 15 nodes (db.ts 10, routes.ts 1, limits.ts 4), 14 DECLARES, 15 DEFINES.
    // BMO-221: ts-dynamic-import 5 nodes (2 MODULEs, METHOD load, MEMBERs m and y), 3 DECLARES,
    // 5 DEFINES: 13. A2a (decision 416): METHOD setTimeout() and its DECLARES add 2: 15. A2b (decision
    // 417): ts-layered adds METHODs ItemAPI.createItem and route.$return, PARAM ItemAPI.createItem.body,
    // 2 DECLARES and 1 HAS_PARAM (6: 134); ts-imports METHOD ItemList.onClick and its DECLARES (2: 26).
    const count = (rung: string) => wanted.filter((x) => x.rung === rung).length;
    expect(
      [
        '10-ts-import',
        '11-ts-receiver-call',
        '12-tsx-routing',
        'ts-decl',
        'ts-layered',
        'ts-imports',
        'ts-dynamic-import',
      ].map(count),
    ).toEqual([10, 11, 10, 100, 134, 26, 15]);
    expect(wanted.length).toBe(306);
  });

  it('emits every IMPORT line of a .ts or .tsx file and its DECLARES, with its listed properties (sprint 85)', () => {
    const wanted = RUNGS.flatMap((rung) =>
      factsOf(rung)
        .filter(tsImportTier)
        .map((w) => ({ rung, w })),
    );
    const missing = wanted.filter(({ rung, w }) => !ofRung(rung).some((g) => holds([w], g)));
    expect(missing.map(({ rung, w }) => `${rung}: ${w.head} ${w.key}`)).toEqual([]);
    // Counted in the expected files: rung 10 holds one IMPORT and its DECLARES; ts-layered ten (one
    // in routes.ts, three in main.ts, two in item_service.ts, two in config.ts: sprint 86; two in
    // limits.ts: sprint 86c);
    // ts-imports twelve (nine in forms.ts, three in view.tsx); ts-dynamic-import three (static
    // $root:0, deferred load:0 and $root:1). Rungs 11 and 12 and ts-decl import nothing.
    const count = (rung: string) => wanted.filter((x) => x.rung === rung).length;
    expect(
      [
        '10-ts-import',
        '11-ts-receiver-call',
        '12-tsx-routing',
        'ts-decl',
        'ts-layered',
        'ts-imports',
        'ts-dynamic-import',
      ].map(count),
    ).toEqual([2, 0, 0, 0, 20, 24, 6]);
  });

  it('emits every Pass B line of a .py file it can know, with its listed properties (U6a.2-4a)', () => {
    const wanted = RUNGS.flatMap((rung) => {
      const all = factsOf(rung);
      return all.filter((w) => passBTier(w, all)).map((w) => ({ rung, w }));
    });
    const missing = wanted.filter(({ rung, w }) => !ofRung(rung).some((g) => holds([w], g)));
    expect(missing.map(({ rung, w }) => `${rung}: ${w.head} ${w.key}`)).toEqual([]);
    // Counted in the expected files: rungs 04, 06, 07, 08 hold 6 CALL + 6 IN_SCOPE + 3 CALLS (04's
    // two, 08's constructor); the Pass A fixture 4 + 4 + 1 (property); the Pass B fixture 14 CALL,
    // 14 IN_SCOPE, 9 REACHING_DEF, 12 CALLS. L2c: rung 14 6 CALL, 6 IN_SCOPE and 1 REACHING_DEF (h1's a).
    // None of its calls names a builtin or a definition of the file, so it has no CALLS.
    // L4b.2 (decisions 281 and 282): each walked METHOD's statement-level REACHING_DEF joins the [cfg]
    // sections, oracle-checked: rungs 07, 08 and 14 add 1, 1 and 26; pass-a 6; pass-b 11. Decision 288:
    // rung 06's load adds a CALL, its IN_SCOPE and its import's 2 REACHING_DEF. N2 (decision 350): the
    // Pass B fixture's nested trace.wrapper calls fn(): one CALL and its IN_SCOPE more (was 60).
    const count = (pick: (rung: string) => boolean) =>
      wanted.filter(({ rung }) => pick(rung)).length;
    expect([
      count((r) => !OWN.has(r)),
      count((r) => r === 'pass-a'),
      count((r) => r === 'pass-b'),
    ]).toEqual([60, 15, 62]);
  });

  it('emits every CALL, IN_SCOPE and REACHING_DEF line of a .ts or .tsx file, and no CALLS (sprints 88a, 88a2)', () => {
    const wanted = RUNGS.flatMap((rung) =>
      factsOf(rung)
        .filter(tsCallTier)
        .map((w) => ({ rung, w })),
    );
    const missing = wanted.filter(({ rung, w }) => !ofRung(rung).some((g) => holds([w], g)));
    expect(missing.map(({ rung, w }) => `${rung}: ${w.head} ${w.key}`)).toEqual([]);
    // Counted in the expected files: rung 10 holds one CALL and its IN_SCOPE; rung 11 two of each;
    // ts-layered fourteen of each (main.ts 8, routes.ts 3, item_service.ts 2, db.ts 1); ts-imports
    // five of each (forms.ts 3, view.tsx 2). Rung 12 and ts-decl call nothing in a walked region.
    // Sprint 88a2: one REACHING_DEF in ts-layered (item_service.ts); in ts-imports view.tsx gains a
    // third CALL and its IN_SCOPE (`count(items)`) and two REACHING_DEFs (forms.ts, view.tsx).
    // BMO-221: ts-dynamic-import holds two CALLs (setTimeout, dynamic import(name)) and two IN_SCOPE.
    const count = (rung: string) => wanted.filter((x) => x.rung === rung).length;
    expect(
      [
        '10-ts-import',
        '11-ts-receiver-call',
        '12-tsx-routing',
        'ts-decl',
        'ts-layered',
        'ts-imports',
        'ts-dynamic-import',
      ].map(count),
    ).toEqual([2, 4, 0, 0, 29, 14, 4]);
    // Decision 224: extract writes no CALLS for a TypeScript call, though rungs 10 and 11 list some.
    const tsCalls = files()
      .filter((f) => !isPython(f.path))
      .flatMap(({ file }) => file.edges.filter((e) => e.type === 'CALLS'));
    expect(tsCalls).toEqual([]);
  });

  it('emits every [cfg] line of a .py file, with its listed properties (L2c)', () => {
    const wanted = RUNGS.flatMap((rung) =>
      factsOf(rung)
        .filter(cfgTier)
        .map((w) => ({ rung, w })),
    );
    const missing = wanted.filter(({ rung, w }) => !ofRung(rung).some((g) => holds([w], g)));
    expect(missing.map(({ rung, w }) => `${rung}: ${w.head} ${w.key}`)).toEqual([]);
    // Decision 402 (BMO-202): was pass-a 39 (greet.inner not walked), pass-b 53 (trace.wrapper had no tier), total 379.
    // Counted in the expected files' [cfg] sections (hand-derived): rungs 02, 03, 05 and 09 hold one
    // METHOD's pass (6 lines each); 04 and 08 17 each; 06 and 07 13 each; 14 194 (the three L2b hand
    // checks: 3 METHOD_RETURN, 12 STATEMENT, 21 CONTROL_STRUCTURE, 5 RETURN, 41 CONTAINS, 65 CFG,
    // 6 HAS_CALL, and L3's 41 CDG: h1 12, h2 13, h3 16); the Pass A fixture 45 (seven walked METHODs,
    // including nested greet.inner's 6 lines); the Pass B fixture 60 (six walked METHODs, including
    // nested trace.wrapper's 7 lines; later's lambda call has no HAS_CALL). No other rung's METHOD
    // branches, so only 14 holds CDG.
    const count = (rung: string) => wanted.filter((x) => x.rung === rung).length;
    expect(
      [
        '02-one-function',
        '03-params',
        '04-local-call',
        '05-class',
        '06-import',
        '07-package',
        '08-receiver-call',
        '09-syntax-error',
        '14-control-flow',
        'pass-a',
        'pass-b',
      ].map(count),
      // Decision 288: rung 06's load adds 9 (METHOD_RETURN, RETURN, 3 CONTAINS, 3 CFG, HAS_CALL).
    ).toEqual([6, 6, 17, 6, 22, 13, 17, 6, 194, 45, 60]);
    expect(wanted.length).toBe(392);
    expect(new Set(wanted.map(({ w }) => w.head))).toEqual(CFG_HEADS);
  });

  it('emits every [cfg] line of a .ts or .tsx file, with its listed properties (L6.2b)', () => {
    const wanted = RUNGS.flatMap((rung) =>
      factsOf(rung)
        .filter(tsCfgTier)
        .map((w) => ({ rung, w })),
    );
    const missing = wanted.filter(({ rung, w }) => !ofRung(rung).some((g) => holds([w], g)));
    expect(missing.map(({ rung, w }) => `${rung}: ${w.head} ${w.key}`)).toEqual([]);
    // Counted in the expected files' [cfg] sections: rung 10 main (7) and helper (3); rung 11
    // Greeter.greet (3) and main (11); rung 12 view.tsx's View (6), misrouted.ts none; ts-decl 27 (six
    // walked METHODs: Store.add, after and make empty, three one-RETURN components); ts-imports 65 (run
    // and ItemList 23; pick 26 and Maybe 16, which branch, so the TS and TSX CONTROL_STRUCTURE and CDG
    // rows are shown, I14); ts-layered 91; ts-dynamic-import 12 (load's and setTimeout()'s expression bodies).
    // A2b (decision 417): each new METHOD's expression body adds 7 (METHOD_RETURN, RETURN, 2 CONTAINS,
    // 2 CFG, HAS_CALL): ts-imports ItemList.onClick (72), ts-layered ItemAPI.createItem and route.$return (105).
    const count = (rung: string) => wanted.filter((x) => x.rung === rung).length;
    expect(
      [
        '10-ts-import',
        '11-ts-receiver-call',
        '12-tsx-routing',
        'ts-decl',
        'ts-imports',
        'ts-layered',
        'ts-dynamic-import',
      ].map(count),
    ).toEqual([10, 14, 6, 27, 72, 105, 12]);
    expect(wanted.length).toBe(246); // A2a (decision 416): ts-dynamic-import's setTimeout() tier adds 6; A2b 21
    expect(wanted.filter(({ w }) => w.key.startsWith('file:misrouted.ts:'))).toEqual([]);
  });

  it('emits every IMPORT line of a .py file and its DECLARES, with its listed properties (BMO-134)', () => {
    const wanted = RUNGS.flatMap((rung) =>
      factsOf(rung)
        .filter(importTier)
        .map((w) => ({ rung, w })),
    );
    const missing = wanted.filter(({ rung, w }) => !ofRung(rung).some((g) => holds([w], g)));
    expect(missing.map(({ rung, w }) => `${rung}: ${w.head} ${w.key}`)).toEqual([]);
    // Counted in the expected files: rungs 06, 07 and 13 hold one IMPORT and its DECLARES each; decision
    // 288 adds rung 06's load's IMPORT, DECLARES METHOD -> IMPORT.
    // r2 (review 1): compared sorted, whatever order the directory listing gives.
    expect(wanted.map(({ rung, w }) => `${rung} ${w.head}`).toSorted()).toEqual([
      '06-import DECLARES',
      '06-import DECLARES',
      '06-import IMPORT',
      '06-import IMPORT',
      '07-package DECLARES',
      '07-package IMPORT',
      '13-inherits DECLARES',
      '13-inherits IMPORT',
    ]);
  });

  it.each([
    ['pass-a', ['broken.py', 'decl.py']],
    ['pass-b', ['calls.py']],
    ['04-local-call', ['main.py']],
    ['14-control-flow', ['main.py']],
    ['ts-decl', ['broken.ts', 'types.ts', 'widget.tsx']],
    ['ts-imports', ['forms.ts', 'view.tsx']],
    ['ts-dynamic-import', ['a.ts', 'b.ts']],
    ['15-cs-types', ['Legacy.cs', 'Shapes.cs']],
    ['16-cs-members', ['Money.cs']],
    ['17-cs-functions', ['Counter.cs', 'Main.cs']],
    ['cs-damaged', ['Broken.cs']],
    [
      'js-layered',
      [
        'src/api/routes.mjs',
        'src/broken.js',
        'src/database/db.js',
        'src/main.mjs',
        'src/services/item_service.cjs',
        'src/services/polyfill.cjs',
        'src/view.jsx',
      ],
    ],
  ])("is %s's whole code tier, SOURCE_FILE aside, each SYMBOL once", (rung, paths) => {
    const fixture = files().filter((f) => f.rung === rung);
    expect(fixture.map((f) => f.path).toSorted()).toEqual(paths);
    // 9J rework (r2-9): extract emits no [resolution] for a LAYERED rung. 04-local-call and
    // pass-b are not LAYERED, so that test still reads their [resolution].
    const sections = new Set(CODE_SECTIONS);
    // Nor for 16-cs-members, whose one line there is a base (U12.2.2's).
    if (LAYERED.has(rung) || rung === '16-cs-members') sections.delete('resolution');
    const want = factsOf(rung, sections).filter((w) => w.head !== 'SOURCE_FILE');
    const got = fixture.flatMap(({ file }) => emitted(file).facts);
    expect(got.map((f) => `${f.head} ${f.key}`).toSorted()).toEqual(
      want.map((w) => `${w.head} ${w.key}`).toSorted(),
    );
    expect(want.filter((w) => !got.some((g) => holds([w], g)))).toEqual([]);
    // Each SYMBOL once (I7): no fixture here has two files minting the same fqn.
    expect(fixture.flatMap(({ file }) => emitted(file).symbols).toSorted()).toEqual(
      [...symbolTargets(want)].toSorted(),
    );
  });

  it("is rung 01's whole code tier, SOURCE_FILE aside", () => {
    const rung01 = files().find((f) => f.rung === '01-empty-module');
    if (rung01 === undefined) throw new Error('rung 01 was not extracted');
    const want = factsOf('01-empty-module').filter((w) => w.head !== 'SOURCE_FILE');
    const { facts, symbols } = emitted(rung01.file);
    expect(facts.map((f) => `${f.head} ${f.key}`).toSorted()).toEqual(
      want.map((w) => `${w.head} ${w.key}`).toSorted(),
    );
    expect(want.filter((w) => !facts.some((g) => holds([w], g)))).toEqual([]);
    expect(symbols).toEqual(['`main.py`/']);
  });

  it.each([
    ['python', pythonAdapter, isPython],
    ['typescript', typeScriptAdapter, isTypeScript],
    ['tsx', tsxAdapter, isTsx],
    ['javascript', javaScriptAdapter, isJavaScript],
    ['csharp', csharpAdapter, isCSharp],
  ] as const)(
    '%s: marks emits exactly the labels and edge types its files show (I14 both ways)',
    (_grammar, adapter, mine) => {
      const manifest = adapter.coverage();
      const shown = new Set(
        files()
          .filter((f) => mine(f.path))
          .flatMap(({ file }) => [
            ...file.nodes.map((n) => n.label),
            ...(file.symbols.length > 0 ? ['SYMBOL'] : []),
            ...file.edges.map((e) => e.type),
          ]),
      );
      const marked = [...Object.entries(manifest.nodes), ...Object.entries(manifest.edges)]
        .filter(([, d]) => d.state === 'emits')
        .map(([key]) => key);
      expect([...shown].toSorted()).toEqual(marked.toSorted());
    },
  );

  it('counts columns in UTF-16 code units on a real tree (I23, r2)', async () => {
    // Line 2 is `x = "` (5), two emoji (2 code units each, 4 UTF-8 bytes each), `"` (1): column 10.
    const outcome = await parseAndExtract('emoji.py', 'y = 1\nx = "\u{1F600}\u{1F600}"');
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    expect(outcome.file.nodes[0]?.range).toEqual({
      startRow: 0,
      startColumn: 0,
      endRow: 1,
      endColumn: 10,
    });
  });

  it('counts TypeScript columns in UTF-16 code units too (I23, sprint 84)', async () => {
    // Line 1 is `const x = "` (11), one emoji (2 code units, 4 UTF-8 bytes), `";` (2): column 15.
    const outcome = await parseAndExtract('emoji.ts', 'const x = "\u{1F600}";\nfunction f() {}\n');
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    expect(outcome.file.nodes.map((n) => [n.id, formatRange(n.range)])).toEqual([
      ['file:emoji.ts:MODULE:$root', '1:0-3:0'],
      ['file:emoji.ts:MEMBER:x', '1:0-1:15'],
      ['file:emoji.ts:METHOD:f', '2:0-2:15'],
      // L6.2b: f's tier, its body empty: METHOD_RETURN, the METHOD's range.
      ['file:emoji.ts:METHOD_RETURN:f', '2:0-2:15'],
    ]);
  });

  it('is deterministic over real trees: a second parse gives byte-identical output (I3)', () => {
    const differ = extracted.filter((e) => JSON.stringify(e.again) !== JSON.stringify(e.outcome));
    expect(differ.map((e) => `${e.rung}/${e.path}`)).toEqual([]);
  });

  // GUARD (BMO-221): a graph without dynamic imports does not change — no IMPORT in any existing
  // expected.cpg (or extracted from its ws/) carries is_dynamic or is_deferred.
  it('GUARD: no IMPORT in fixtures/ladder or pass-a/pass-b/ts-imports/ts-decl carries is_dynamic or is_deferred (BMO-221)', () => {
    const existing = [
      ...readdirSync(LADDER).filter((rung) => /^\d\d-/.test(rung)),
      'pass-a',
      'pass-b',
      'ts-imports',
      'ts-decl',
    ];
    const inGoldens = existing.flatMap((rung) =>
      factsOf(rung)
        .filter(
          (f) => f.head === 'IMPORT' && (f.props.has('is_dynamic') || f.props.has('is_deferred')),
        )
        .map((f) => `${rung}: ${f.key}`),
    );
    const inExtracted = files()
      .filter((f) => existing.includes(f.rung))
      .flatMap(({ rung, file }) =>
        file.nodes
          .filter(
            (n) =>
              n.label === 'IMPORT' &&
              ('is_dynamic' in n.properties || 'is_deferred' in n.properties),
          )
          .map((n) => `${rung}: ${n.id}`),
      );
    expect([inGoldens, inExtracted]).toEqual([[], []]);
  });
});
