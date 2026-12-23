// BMO-229 R1i (controller decision 420, amending 334 and 409): the `this` forms of
// RefSite.receiverType through createExtractor on real trees. Every expected value is worked out by
// hand from decision 420's rule text and tsc's semantics, never read
// from running code:
// - (b) inherited `this.N()`: in a method region of class C (no `this` parameter; since BMO-174,
//   decisions 496 and 497, a static one, a field and a static block too, and `super.N()`) where C
//   has a `typeBases` entry (decision 419: a top-level class with an `extends` clause, `complete`
//   false included), a call with name parts `this` and N, no computedReceiver, and no declaration of
//   any kind under N in C's body carries receiverType C and no receiverPath;
// - (d) R1h inherited `this.P.N()`: the same region, name parts `this`, P and N, C's body declares
//   nothing under P (a parameter property included), and guard forms (a)/(b) do not narrow `this.P`
//   anywhere in C's body: receiverType C, receiverPath [P] (or [P?] for `this.P?.N`); form (c) sets
//   receiverMemberTested;
// - a method whose first parameter is `this` has no R1b this-property receiverType either.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type SourceRange } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, RefSite } from './contract';
import { createExtractor } from './extractor';

const WASM = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const reg = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) reg.register(lang);
reg.freeze();
const load = async (r: { readonly wasmFile: string }) => ({
  ok: true as const,
  bytes: new Uint8Array(await readFile(join(WASM, r.wasmFile))),
  origin: r.wasmFile,
});
const service = createParseService({ registry: reg, source: { describe: () => WASM, load } });
afterAll(() => service.dispose());

async function extract(source: string, path: string): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const out = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (out.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(out)}`);
    return out.file;
  } finally {
    parsed.handle.release();
  }
}

const sliceLine = (src: string, r: SourceRange): string =>
  r.startRow === r.endRow
    ? (src.split('\n')[r.startRow] ?? '').slice(r.startColumn, r.endColumn)
    : '';

/** The one call site of the one CALL whose text is `callText` (on one line). */
function callSiteFor(file: ExtractedFile, source: string, callText: string): RefSite {
  const nodes = file.nodes.filter(
    (n) => n.label === 'CALL' && sliceLine(source, n.range) === callText,
  );
  const [only, extra] = nodes;
  if (!only || extra) {
    throw new Error(`expected 1 CALL for ${callText}, got ${String(nodes.length)}`);
  }
  const [site, more] = file.refSites.filter((s) => s.kind === 'call' && s.nodeId === only.id);
  if (!site || more) throw new Error(`expected 1 site for ${only.id}`);
  return site;
}

/** `<receiverType or -> <receiverPath joined by , or -> <y|n receiverMemberTested>`. */
const fields = (site: RefSite): string =>
  `${site.receiverType ?? '-'} ${site.receiverPath?.join(',') ?? '-'} ${
    site.receiverMemberTested === true ? 'y' : 'n'
  }`;

const rows = (raw: string): string[][] =>
  raw
    .trim()
    .split('\n')
    .map((l) => {
      const cells = l.split(' :: ').map((c) => c.trim());
      if (cells.length !== 4) throw new Error(`expected 4 cells: ${l}`);
      return cells;
    });

const HEADER = `import { X } from './x';
import { Base, C2, Mock } from './base';
import { mixin } from './mix';
interface Bar { m(): void; client: { get(): void } }
declare function assertClient(c: unknown): asserts c is Mock;
`;

// label :: code (after HEADER, in src/use.ts) :: call text :: fields (receiverType path tested)
const ROWS = rows(`
(b) inherited this.m() :: export class Z extends X { c() { this.m(); } } :: this.m() :: Z - n
(b) through an arrow in the method :: export class Z extends X { c() { [1].forEach(() => this.m()); } } :: this.m() :: Z - n
(b) in the constructor :: export class Z extends X { constructor() { super(); this.m(); } } :: this.m() :: Z - n
(b) mixin base: the entry is incomplete, receiverType still set (the resolver refuses) :: export class Z extends mixin(X) { c() { this.m(); } } :: this.m() :: Z - n
(b) a static region (BMO-174, 496c: receiverStatic, class-this.test.ts) :: export class Z extends X { static c() { this.m(); } } :: this.m() :: Z - n
(b) a non-arrow nested function: none :: export class Z extends X { c() { [1].forEach(function () { this.m(); }); } } :: this.m() :: - - n
(b) no extends: none :: export class Z { c() { this.m(); } } :: this.m() :: - - n
(b) own method under N: beside thisMethod (BMO-174, 498) :: export class Z extends X { m() {} c() { this.m(); } } :: this.m() :: Z - n
(b) own private method under N: none :: export class Z extends X { private m() {} c() { this.m(); } } :: this.m() :: - - n
(b) own getter under N: none :: export class Z extends X { get m() { return () => 1; } c() { this.m(); } } :: this.m() :: - - n
(b) own field under N: none :: export class Z extends X { m = () => 1; c() { this.m(); } } :: this.m() :: - - n
(b) own parameter property under N: none :: export class Z extends X { constructor(private m: () => void) { super(); } c() { this.m(); } } :: this.m() :: - - n
(b) own abstract signature under N: beside thisMethod :: export abstract class Z extends X { abstract m(): void; c() { this.m(); } } :: this.m() :: Z - n
(b) own static method under N: no declaration of the instance's (BMO-174, 502) :: export class Z extends X { static m() {} c() { this.m(); } } :: this.m() :: Z - n
(b) own overload signatures under N: beside thisMethod :: export class Z extends X { m(a: string): void; m(a: number): void; m(a: unknown): void {} c() { this.m(1); } } :: this.m(1) :: Z - n
(b) own bodiless abstract overloads under N: beside thisMethod :: export abstract class Z extends X { abstract m(a: string): void; abstract m(a: number): void; c() { this.m(1); } } :: this.m(1) :: Z - n
(b) a class declared in a function: none :: export function f() { class Z extends X { c() { this.m(); } } return Z; } :: this.m() :: - - n
(b) a class declared in a method of a top-level class: none :: export class Z extends X { c() { class In { d() { this.m(); } } return In; } } :: this.m() :: - - n
(b) a this parameter: none :: export class Z extends X { c(this: Bar) { this.m(); } } :: this.m() :: - - n
(b) super.m() (BMO-174, 496e) :: export class Z extends X { c() { super.m(); } } :: super.m() :: Z - n
(d) inherited this.P.N() :: export class S extends Base { m() { this.client.get(); } } :: this.client.get() :: S client n
(d) optional call on this.P :: export class S extends Base { m() { this.client?.get(); } } :: this.client?.get() :: S client? n
(d) non-null this.P :: export class S extends Base { m() { this.client!.get(); } } :: this.client!.get() :: S client n
(d) in an arrow in a getter :: export class S extends Base { get g() { return () => this.client.get(); } } :: this.client.get() :: S client n
(d) own P as a parameter property: R1b's own form answers instead :: export class S extends Base { constructor(private client: C2) { super(); } m() { this.client.get(); } } :: this.client.get() :: C2 - n
(d) own P as a field: R1b's own form answers instead :: export class S extends Base { client!: C2; m() { this.client.get(); } } :: this.client.get() :: C2 - n
(d) own P as a getter: none :: export class S extends Base { get client() { return new C2(); } m() { this.client.get(); } } :: this.client.get() :: - - n
(d) guard (a) instanceof on this.P that holds elsewhere (BMO-270) :: export class S extends Base { m() { if (this.client instanceof Mock) {} this.client.get(); } } :: this.client.get() :: S client n
(d) guard (b) assertion on this.P in another method (BMO-270) :: export class S extends Base { n() { assertClient(this.client); } m() { this.client.get(); } } :: this.client.get() :: S client n
(d) guard (c) member test on this.P that holds elsewhere (BMO-270) :: export class S extends Base { m() { if (this.client.ready()) {} this.client.get(); } } :: this.client.get() :: S client n
(d) a static region: none :: export class S extends Base { static m() { this.client.get(); } } :: this.client.get() :: - - n
(d) no extends: none :: export class S { m() { this.client.get(); } } :: this.client.get() :: - - n
(d) a this parameter: none :: export class S extends Base { m(this: Bar) { this.client.get(); } } :: this.client.get() :: - - n
(d) a class declared in a function: none :: export function f() { class S extends Base { m() { this.client.get(); } } return S; } :: this.client.get() :: - - n
(d) R1b's former bare row "inherited property" (B declares s, C extends B) :: class B { s!: C2 } export class C extends B { m() { this.s.get(); } } :: this.s.get() :: C s n
R1b own form under a this parameter: none (a pre-existing wrong edge) :: export class K { p!: C2; m(this: Bar) { this.p.get(); } } :: this.p.get() :: - - n
(b) a this parameter after a comment: none :: export class Z extends X { c(/* why */ this: Bar) { this.m(); } } :: this.m() :: - - n
(d) a this parameter after a comment: none :: export class S extends Base { m(/* why */ this: Bar) { this.client.get(); } } :: this.client.get() :: - - n
R1b own form under a this parameter after a comment: none :: export class K { p!: C2; m(/* why */ this: Bar) { this.p.get(); } } :: this.p.get() :: - - n
R1b own form without a this parameter (control) :: export class K { p!: C2; m(x: number) { this.p.get(); void x; } } :: this.p.get() :: C2 - n
`);

describe('RefSite.receiverType: the `this` forms (BMO-229 R1i + R1h, decision 420)', () => {
  it.each(ROWS)('%s', async (_label, code = '', callText = '', want = '') => {
    const src = `${HEADER}${code}\n`;
    const site = callSiteFor(await extract(src, 'src/use.ts'), src, callText);
    expect(fields(site)).toBe(want);
  });

  it('(b) and (d) beside each other in one method, with an own member and an inherited one', async () => {
    const src = `${HEADER}export class S extends Base {
  own(): void {}
  m() {
    this.own();
    this.inherited();
    this.client.get();
  }
}
`;
    const file = await extract(src, 'src/use.ts');
    expect(
      ['this.own()', 'this.inherited()', 'this.client.get()'].map((t) =>
        fields(callSiteFor(file, src, t)),
      ),
    ).toEqual(['S - n', 'S - n', 'S client n']);
  });

  // An anonymous `export default class extends X` is the class `default` (loop 13 decision 617), so its
  // `this.m()` has the receiver fields of a declared class's.
  it('(b) an anonymous default-exported class: `this` is of the class `default`', async () => {
    const src = `${HEADER}export default class extends X { c() { this.m(); } }\n`;
    const file = await extract(src, 'src/use.ts');
    const named = src.replace('default class', 'default class N');
    const twin = callSiteFor(await extract(named, 'src/use.ts'), named, 'this.m()');
    expect(fields(twin)).toBe('N - n');
    expect(fields(callSiteFor(file, src, 'this.m()'))).toBe('default - n');
  });

  it('TSX alike, and a JavaScript file too (BMO-174, decision 497; BMO-268, decision 520b)', async () => {
    const code = 'export class Z extends X { c() { this.m(); this.client.get(); } }\n';
    const tsx = `${HEADER}${code}`;
    const tsxFile = await extract(tsx, 'src/use.tsx');
    expect(
      ['this.m()', 'this.client.get()'].map((t) => fields(callSiteFor(tsxFile, tsx, t))),
    ).toEqual(['Z - n', 'Z client n']);
    const js = `import { X } from './x';\n${code}`;
    const jsFile = await extract(js, 'src/use.js');
    expect(
      ['this.m()', 'this.client.get()'].map((t) => fields(callSiteFor(jsFile, js, t))),
    ).toEqual(['Z - n', 'Z client n']);
  });
});
