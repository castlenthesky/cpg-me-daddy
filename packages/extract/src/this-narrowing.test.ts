// Where a type test of `this.P` HOLDS (BMO-270, controller decision 524; C-EXTRACT
// RefSite.receiverType), through createExtractor on real trees. A test refuses the calls that
// TypeScript narrows by it and no other, so every expected reading of FLOW is what the checker
// (TypeScript 5.9, strict, over HEAD and the row's code) answers for the row's last `.m()`: the m of
// the declared class T is T's reading, the m of S (or of S or R) is none. For the rows of UNTOLD the
// checker answers T's m from a declaration that may stand in another file, and the contract says such a
// call is refused. The other tables' values come from the contract's text.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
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

async function extract(source: string, path = 'src/use.ts'): Promise<ExtractedFile> {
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
    if (out.file.syntaxError !== undefined) throw new Error(out.file.syntaxError);
    return out.file;
  } finally {
    parsed.handle.release();
  }
}

const rows = (raw: string, cells: number): string[][] =>
  raw
    .trim()
    .split('\n')
    .map((line) => {
      const row = line.split(' :: ').map((cell) => cell.trim());
      if (row.length !== cells) throw new Error(`expected ${String(cells)} cells: ${line}`);
      return row;
    });

/** `<receiverType or receiverBuiltin>.<receiverPath> <the members receiverTestedBy names>`, or `-`. */
const reading = (site: RefSite): string => {
  const root = site.receiverType ?? site.receiverBuiltin ?? (site.receiverCall && 'call');
  if (root === undefined) return '-';
  const tested = site.receiverMemberTested === true ? ['tested by'] : [];
  return [
    [root, ...(site.receiverPath ?? [])].join('.'),
    ...tested,
    ...(site.receiverTestedBy ?? []),
  ].join(' ');
};

/** The readings of the calls of a member named `name`, in source order. */
async function readingsOf(source: string, name = 'm'): Promise<string[]> {
  const sites = (await extract(source)).refSites.filter(
    (site) => site.kind === 'call' && site.nameParts.at(-1) === name,
  );
  return sites
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map(reading);
}

const HEAD = `class T { m(): number { return 0; } has(): boolean { return true; } isS(): this is S { return true; } }
class S extends T { s = 1; m(): number { return 1; } } class R extends T { r = 1; m(): number { return 2; } }
class O { p!: T; q!: T; has(): boolean { return true; } } declare const o: O; declare const t: T, u: T, s: S, b: boolean, k: number;
declare function x(...a: unknown[]): boolean; declare function run(f: () => void): void; declare function fail(): never;
declare function isS(v: unknown): v is S; declare function isG<U>(v: unknown): v is U;
declare function assertS(v: unknown): asserts v is S; declare function assert(v: unknown): asserts v;
declare const h: { assertS(v: unknown): asserts v is S; isS(v: unknown): v is S };
declare function isNth(i: number, v: unknown): v is S; declare const kind: 'a' | 'b'; class Q { readonly p!: T; }
`;
// The method `other` says what every row says besides: a test in `f` refuses no call of another method.
const inClass = (code: string): string =>
  `${HEAD}class C { p!: T; q!: T; readonly r!: T; n?: T; o!: O; readonly ro!: O; reset(): void {}
other() { this.p.m(); this.r.m(); this.n!.m(); this.o.p.m(); }
async f() { ${code} } }
`;
const OTHER = ['T', 'T', 'T', 'O.p'];

// label :: the reading of the last `.m()` :: the code of the method f
const FLOW = rows(
  `
true branch :: - :: if (this.p instanceof S) this.p.m();
else branch :: T :: if (this.p instanceof S) return; else this.p.m();
after an if without a jump :: T :: if (this.p instanceof S) { x(); } this.p.m();
after a negated early return :: - :: if (!(this.p instanceof S)) return; this.p.m();
after an early return :: T :: if (this.p instanceof S) return; this.p.m();
after a negated throw :: - :: if (!(this.p instanceof S)) { throw 1; } this.p.m();
before the test :: T :: this.p.m(); if (this.p instanceof S) return;
and :: - :: if (this.p instanceof S && this.p.m()) x();
and, left of the test :: T :: if (this.p.m() && this.p instanceof S) x();
and, else branch :: T :: if (b && this.p instanceof S) x(); else this.p.m();
or, right side :: T :: if (this.p instanceof S || this.p.m()) x();
or, negated, right side :: - :: if (!(this.p instanceof S) || this.p.m()) x();
or, branch :: T :: if (b || this.p instanceof S) this.p.m();
or, both sides test :: - :: if (this.p instanceof S || this.p instanceof R) this.p.m();
or, negated, after a return :: - :: if (b || !(this.p instanceof S)) return; this.p.m();
and, negated, after a return :: T :: if (b && !(this.p instanceof S)) return; this.p.m();
ternary, yes :: - :: x(this.p instanceof S ? this.p.m() : 0);
ternary, no :: T :: x(this.p instanceof S ? 0 : this.p.m());
after a ternary :: T :: x(this.p instanceof S ? 1 : 0); this.p.m();
&& as a value, then the call :: T :: const y = this.p instanceof S && x(); this.p.m();
predicate, yes :: - :: if (isS(this.p)) this.p.m();
predicate, negated return :: - :: if (!isS(this.p)) return; this.p.m();
predicate with type arguments, negated return :: - :: if (!isG<S>(this.p)) return; this.p.m();
predicate not in a test :: T :: const y = x(isS(this.p)); this.p.m();
predicate awaited :: T :: if (await isS(this.p)) this.p.m();
predicate === true :: - :: if (isS(this.p) === true) this.p.m();
predicate !== true, return :: - :: if (isS(this.p) !== true) return; this.p.m();
predicate === false, return :: - :: if (isS(this.p) === false) return; this.p.m();
instanceof !== false :: - :: if ((this.p instanceof S) !== false) this.p.m();
assertion statement :: - :: assertS(this.p); this.p.m();
assertion statement, before :: T :: this.p.m(); assertS(this.p);
assertion statement, awaited :: T :: await assertS(this.p); this.p.m();
assertion of a condition :: - :: assert(this.p instanceof S); this.p.m();
assertion of a predicate :: - :: assert(isS(this.p)); this.p.m();
assertion of a not :: T :: assert(!(this.p instanceof S)); this.p.m();
assertion in one branch :: T :: if (b) assertS(this.p); this.p.m();
assertion in both branches :: - :: if (b) assertS(this.p); else assertS(this.p); this.p.m();
assertion through a member :: - :: h.assertS(this.p); this.p.m();
assignment after the test :: T :: if (!(this.p instanceof S)) return; this.p = t; this.p.m();
assignment in both branches :: T :: if (!(this.p instanceof S)) return; if (b) this.p = t; else this.p = u; this.p.m();
assignment of another property :: - :: if (!(this.p instanceof S)) return; this.q = t; this.p.m();
assignment by destructuring, array :: T :: if (!(this.p instanceof S)) return; [this.p] = [t]; this.p.m();
assignment by destructuring, object :: T :: if (!(this.p instanceof S)) return; ({ a: this.p } = { a: t }); this.p.m();
assignment by a for of :: T :: if (!(this.p instanceof S)) return; for (this.p of [t]) { const y = x(); } this.p.m();
assignment in the test :: - :: if ((this.p = t) instanceof S) this.p.m();
assignment with ??= :: T :: if (!(this.p instanceof S)) return; this.p ??= t; this.p.m();
a call between :: - :: if (!(this.p instanceof S)) return; this.reset(); this.p.m();
a callback, test outside :: T :: if (!(this.p instanceof S)) return; run(() => this.p.m());
a callback, test inside :: - :: run(() => { if (this.p instanceof S) this.p.m(); });
a test in a callback, call outside :: T :: run(() => { assertS(this.p); }); this.p.m();
an arrow called at once :: - :: if (!(this.p instanceof S)) return; (() => { this.p.m(); })();
an async arrow called at once :: T :: if (!(this.p instanceof S)) return; (async () => { this.p.m(); })();
a test in an arrow called at once :: - :: (() => { assertS(this.p); })(); this.p.m();
an arrow called at once that returns early :: T :: (() => { if (b) return; assertS(this.p); })(); this.p.m();
while, condition :: - :: while (this.p instanceof S) { this.p.m(); }
while, negated condition, after :: - :: while (!(this.p instanceof S)) { x(); } this.p.m();
while, after a condition with a break :: T :: while (!(this.p instanceof S)) { if (b) break; } this.p.m();
while, test before, assigned at the end :: T :: if (!(this.p instanceof S)) return; while (b) { const y = this.p.m(); this.p = t; }
while, test before, assigned then left :: - :: if (!(this.p instanceof S)) return; while (b) { this.p.m(); this.p = t; break; }
while true with a tested break, after :: - :: while (true) { if (this.p instanceof S) break; } this.p.m();
while, continue unless tested :: - :: while (b) { if (!(this.p instanceof S)) continue; this.p.m(); }
while, tested late :: T :: while (b) { this.p.m(); if (!(this.p instanceof S)) return; }
while, continue past an assertion :: T :: if (!(this.p instanceof S)) return; while (b) { if (x()) { this.p = t; continue; } } this.p.m();
do while, condition, after :: - :: do { x(); } while (!(this.p instanceof S)); this.p.m();
do while, test in the body, after :: - :: do { assertS(this.p); } while (b); this.p.m();
do while, continue skips the test :: T :: do { if (b) continue; assertS(this.p); } while (x()); this.p.m();
for, condition :: - :: for (; this.p instanceof S; ) { this.p.m(); }
for, increment :: - :: for (; this.p instanceof S; this.p.m()) { x(); }
for, no condition, tested break, after :: - :: for (;;) { if (this.p instanceof S) break; } this.p.m();
for, initializer assertion does not hold a test :: T :: for (let i = 0; i < 1; i++) { assertS(this.p); } this.p.m();
for of, test in the body, after :: T :: for (const i of [1]) { assertS(this.p); } this.p.m();
labeled continue :: - :: a: for (;;) { for (;;) { if (!(this.p instanceof S)) continue a; this.p.m(); } }
labeled break :: - :: a: { if (this.p instanceof S) break a; return; } this.p.m();
labeled break, two ways :: T :: a: { if (b) break a; assertS(this.p); } this.p.m();
labeled break out of a loop :: - :: a: while (true) { while (true) { if (this.p instanceof S) break a; if (b) break; } return; } this.p.m();
switch true, case :: - :: switch (true) { case this.p instanceof S: this.p.m(); break; default: x(); }
switch true, default :: T :: switch (true) { case this.p instanceof S: x(); break; default: this.p.m(); }
switch true, the next case :: T :: switch (true) { case this.p instanceof S: x(); case b: this.p.m(); }
switch, test before :: - :: if (!(this.p instanceof S)) return; switch (k) { case 1: this.p.m(); }
switch, assertion in a case, next case :: T :: switch (k) { case 1: assertS(this.p); case 2: this.p.m(); }
switch, assertion in a case, same case :: - :: switch (k) { case 1: assertS(this.p); this.p.m(); }
switch, assertion in every case, after :: - :: switch (k) { case 1: assertS(this.p); break; default: assertS(this.p); } this.p.m();
switch, continue in a loop :: - :: for (const i of [1]) { switch (k) { case 1: if (!(this.p instanceof S)) continue; this.p.m(); } }
try, test before :: - :: if (!(this.p instanceof S)) return; try { this.p.m(); } catch { x(); }
try, assertion, after with a catch that returns :: - :: try { assertS(this.p); } catch { return; } this.p.m();
try, assertion, in the catch :: T :: try { assertS(this.p); } catch { this.p.m(); }
try, test before, in the catch :: - :: if (!(this.p instanceof S)) return; try { x(); } catch { this.p.m(); }
try, test before, assigned in the try, in the catch :: T :: if (!(this.p instanceof S)) return; try { this.p = t; x(); this.p = s; } catch { this.p.m(); }
try, assertion, after the finally :: - :: try { assertS(this.p); } finally { x(); } this.p.m();
finally asserts, after :: - :: try { x(); } finally { assertS(this.p); } this.p.m();
a constant, readonly :: - :: const ok = this.r instanceof S; if (ok) this.r.m();
a constant, readonly, else :: T :: const ok = this.r instanceof S; if (ok) x(); else this.r.m();
a constant, readonly, not :: - :: const ok = !(this.r instanceof S); if (ok) return; this.r.m();
a constant, readonly, predicate :: - :: const ok = b && isS(this.r); if (ok) this.r.m();
a constant, readonly, of a constant :: - :: const ok = this.r instanceof S; const also = ok; if (also) this.r.m();
a constant, readonly, in a callback :: - :: const ok = this.r instanceof S; run(() => { if (ok) this.r.m(); });
a constant, not readonly :: T :: const ok = this.p instanceof S; if (ok) this.p.m();
a constant with a type :: T :: const ok: boolean = this.r instanceof S; if (ok) this.r.m();
a let :: T :: let ok = this.r instanceof S; if (ok) this.r.m();
a constant that is not tested :: T :: const ok = this.r instanceof S; this.r.m();
the call in a nested function declared after :: T :: if (!(this.p instanceof S)) return; const f = () => { this.p.m(); }; f();
a never call :: - :: if (!(this.p instanceof S)) fail(); this.p.m();
a comma :: - :: if ((x(), this.p instanceof S)) this.p.m();
non-null :: - :: if (this.n! instanceof S) this.n!.m();
deeper, tested at the end :: - :: if (this.o.p instanceof S) this.o.p.m();
deeper, assigned above :: O.p :: if (!(this.o.p instanceof S)) return; this.o = o; this.o.p.m();
a constant shadowed in a block, after :: - :: const ok = this.r instanceof S; { const ok = b; x(ok); } if (ok) this.r.m();
a constant shadowed by a loop variable, after :: - :: const ok = this.r instanceof S; for (let ok = 0; ok < 1; ok++) x(); if (ok) this.r.m();
a constant declared after the arrow that tests it :: - :: const f = () => { if (ok) this.r.m(); }; const ok = this.r instanceof S; f();
a string key :: - :: if (this['p'] instanceof S) this.p.m();
optional call :: - :: if (this.n instanceof S) this.n?.m();
finally, after an early return in the try :: - :: try { if (!(this.p instanceof S)) return; } finally { x(); } this.p.m();
a ternary as a condition :: T :: if (b ? this.p instanceof S : false) this.p.m();
if (true) :: - :: if (true) { assertS(this.p); } this.p.m();
a template :: T :: const z = \`\${this.p instanceof S}\`; this.p.m();
switch true, two cases one body :: - :: switch (true) { case this.p instanceof S: case this.p instanceof R: this.p.m(); }
switch true, negated case, after :: - :: switch (true) { case !(this.p instanceof S): return; } this.p.m();
for await, test before :: - :: if (!(this.p instanceof S)) return; for await (const i of [1]) { this.p.m(); }
an index write of the field :: T :: if (!(this.p instanceof S)) return; this['p'] = t; this.p.m();
delete :: T :: if (!(this.n instanceof S)) return; delete this.n; this.n!.m();
nullish assignment of a test inside :: T :: if (this.p instanceof S && (this.p = t)) this.p.m();
while true, no break, after a labeled :: - :: a: while (true) { if (!(this.p instanceof S)) return; while (b) { continue a; } break; } this.p.m();
an arrow called at once with an argument :: - :: if (!(this.p instanceof S)) return; ((v: number) => this.p.m())(1);
a constant declared where the test holds, in a callback :: - :: if (!(this.r instanceof S)) return; const ok = this.r instanceof S; run(() => { if (ok) this.r.m(); });
a constant in a switch case, after :: - :: const ok = this.r instanceof S; switch (k) { case 1: const ok = b; x(ok); } if (ok) this.r.m();
a let without a value shadows a constant :: T :: const ok = this.r instanceof S; { let ok; ok = b; if (ok) this.r.m(); }
a constant of an and :: - :: const ok = b && this.r instanceof S; if (!ok) return; this.r.m();
an else if, after the first test :: T :: if (this.p instanceof S) x(); else if (b) this.p.m();
an optional call in a chain before the property :: - :: if (this.o?.p instanceof S) this.o.p.m();
a function expression called at once, another name for this :: - :: const self = this; if (!(self.p instanceof S)) return; (function () { self.p.m(); })();
a function expression called later, another name for this :: T :: const self = this; if (!(self.p instanceof S)) return; run(function () { self.p.m(); });
a generator called at once, another name for this :: T :: const self = this; if (!(self.p instanceof S)) return; (function* () { self.p.m(); })();
an async function called at once, another name for this :: T :: const self = this; if (!(self.p instanceof S)) return; (async function () { self.p.m(); })();
switch, all cases without default, after :: - :: switch (b) { case true: assertS(this.p); break; case false: assertS(this.p); break; } this.p.m();
switch, all cases without default, one returns :: - :: switch (kind) { case 'a': if (!isS(this.p)) return; break; case 'b': return; } this.p.m();
switch, all cases leave, in the other branch :: - :: if (this.p instanceof S) { this.q = t; } else { switch (b) { case true: return; case false: return; } } this.p.m();
switch true, default before a negated case :: - :: switch (true) { default: this.p.m(); break; case !(this.p instanceof S): x(); }
switch true, the case after a negated case :: - :: switch (true) { case !(this.p instanceof S): x(); break; case b: this.p.m(); }
switch true, a comment between the cases :: - :: switch (true) { case b: x(); break; /* then */ case this.p instanceof S: this.p.m(); }
assignment in a callback between :: - :: if (!(this.p instanceof S)) return; run(() => { this.p = t; }); this.p.m();
assignment in a branch that leaves :: - :: if (!(this.p instanceof S)) return; if (b) { this.p = t; return; } this.p.m();
assignment in an arrow called at once :: T :: if (!(this.p instanceof S)) return; (() => { this.p = t; })(); this.p.m();
assignment through another name for this :: - :: const self = this; if (!(this.p instanceof S)) return; self.p = t; this.p.m();
assignment with += :: - :: if (!isS(this.p)) return; this.p += 1; this.p.m();
assignment with ++ :: - :: if (!isS(this.p)) return; this.p++; this.p.m();
a constant, an assignment, then its test :: - :: const ok = this.r instanceof S; this.r = t; if (ok) this.r.m();
a constant, its test, then an assignment :: T :: const ok = this.r instanceof S; if (!ok) return; this.r = t; this.r.m();
a constant of a deeper property, the first not readonly :: O.p :: const ok = this.o.p instanceof S; if (ok) this.o.p.m();
a predicate's second argument :: - :: if (isNth(k, this.p)) this.p.m();
a predicate through a member :: - :: if (h.isS(this.p)) this.p.m();
true === predicate :: - :: if (true === isS(this.p)) this.p.m();
predicate == true :: - :: if (isS(this.p) == true) this.p.m();
a property in parentheses :: - :: if ((this.p) instanceof S) this.p.m();
a predicate of an assignment :: - :: if (isS((this.p = t))) this.p.m();
assertion before a comma :: - :: assertS(this.p), this.p.m();
assertion before a comma, the next statement :: - :: assertS(this.p), x(); this.p.m();
in a return, ternary :: - :: return this.p instanceof S ? this.p.m() : 0;
in a statement, and :: - :: this.p instanceof S && this.p.m();
in an initializer, ternary :: - :: const y = isS(this.p) ? this.p.m() : 0;
in an arrow's expression :: - :: run(() => this.p instanceof S && this.p.m());
finally, test before :: - :: if (!(this.p instanceof S)) return; try { x(); } finally { this.p.m(); }
finally, assertion in the try :: T :: try { assertS(this.p); } finally { this.p.m(); }
finally, early return in the try :: T :: try { if (!(this.p instanceof S)) return; } finally { this.p.m(); }
catch, a call before an assignment in the try :: - :: if (!(this.p instanceof S)) return; try { fail(); this.p = t; } catch { this.p.m(); }
instanceof the declared type :: T :: if (this.p instanceof T) this.p.m();
instanceof the declared type, optional field :: T :: if (!(this.n instanceof T)) return; this.n!.m();
instanceof the declared type and another :: - :: if (this.p instanceof T && this.p instanceof S) this.p.m();
an awaited call in the other branch :: T :: if (!(this.p instanceof S)) await x(); this.p.m();
a call in an initializer in the other branch :: T :: if (!(this.p instanceof S)) { const y = x(); } this.p.m();
a never call, then another statement :: - :: if (!(this.p instanceof S)) { fail(); this.q = t; } this.p.m();
a never call in a loop that assigns :: - :: if (!(this.p instanceof S)) return; while (b) { this.p = t; fail(); } this.p.m();
a call before the branch that tests :: T :: x(); if (this.p instanceof S) { this.q = t; } this.p.m();
a call before a loop that assigns :: T :: if (!(this.p instanceof S)) return; x(); while (b) { this.p = t; } this.p.m();
a call before an arrow called at once :: T :: x(); (() => { if (b) return; assertS(this.p); })(); this.p.m();
a call before a try that assigns, in the catch :: T :: if (!(this.p instanceof S)) return; x(); try { this.p = t; } catch { this.p.m(); }
a call in a part of the other branch :: T :: if (this.p instanceof S) { this.q = t; } else { if (b) x(); } this.p.m();
a test assigned to a variable, as the condition :: - :: let y; if ((y = this.p instanceof S)) this.p.m();
a constant that holds no test, declared where one holds :: T :: if (!(this.r instanceof S)) return; const y = b; run(() => { if (y) this.r.m(); });
`,
  3,
);

// label :: code. Only a declaration tells whether the test still holds at the call: that of the function
// or member called, of the value of the `switch`, or of O's p.
const UNTOLD = rows(
  `
x may be an assertion of its argument :: x(assertS(this.p)); this.p.m();
x may never return :: try { assertS(this.p); } catch { x(); } this.p.m();
x may never return, in a loop :: if (!(this.p instanceof S)) return; for (this.p of [t]) x(); this.p.m();
m may never return, before an assignment :: if (!(this.p instanceof S)) return; while (b) { this.p.m(); this.p = t; }
the cases may be all there are: the type of k :: switch (k) { case 1: assertS(this.p); break; } this.p.m();
whether O declares p readonly :: const ok = this.ro.p instanceof S; if (!ok) return; this.ro.p.m();
`,
  2,
);

// label :: the reading :: code. Form (c): the reading names the members that the tests call.
const MEMBER_TESTS = rows(
  `
in the branch it guards :: T tested by has :: if (this.p.has()) this.p.m();
after a negated early return :: T tested by has :: if (!this.p.has()) return; this.p.m();
as the left side of && :: T tested by has :: x(this.p.has() && this.p.m());
as a loop's condition :: T tested by has :: while (this.p.has()) { this.p.m(); }
two members, sorted :: T tested by has isS :: if (this.p.isS() && this.p.has()) this.p.m();
one member, twice :: T tested by has :: if (this.p.has() && b && this.p.has()) this.p.m();
in the else branch :: T :: if (this.p.has()) x(); else this.p.m();
after the if :: T :: if (this.p.has()) x(); this.p.m();
after an assignment :: T :: if (!this.p.has()) return; this.p = t; this.p.m();
in a callback :: T :: if (!this.p.has()) return; run(() => { this.p.m(); });
through a constant, readonly :: T tested by has :: const ok = this.r.has(); if (ok) this.r.m();
through a constant of a constant, readonly :: T tested by has :: const ok = this.r.has(); const also = ok; if (also) this.r.m();
through a constant, not readonly :: T :: const ok = this.p.has(); if (ok) this.p.m();
beside instanceof :: - :: if (this.p.has() && this.p instanceof S) this.p.m();
in the branch, optional call :: T tested by isS :: if (this.n?.isS()) this.n!.m();
after a negated early return, optional call :: T tested by isS :: if (!this.n?.isS()) return; this.n!.m();
of a non-null receiver :: T tested by isS :: if (this.n!.isS()) this.n!.m();
of a string key :: T tested by isS :: if (this['p'].isS()) this.p.m();
as an assertion's argument :: T tested by isS :: assert(this.p.isS()); this.p.m();
compared with true :: T tested by isS :: if (this.p.isS() === true) this.p.m();
as a case of switch true :: T tested by isS :: switch (true) { case this.p.isS(): this.p.m(); }
or instanceof, the member tells :: T tested by isS :: if (this.p.isS() || this.p instanceof S) this.p.m();
instanceof or a member, the member tells :: T tested by has :: if (this.p instanceof S || this.p.has()) this.p.m();
in one branch, an assertion in the other :: T tested by isS :: if (b) { if (!this.p.isS()) return; } else assertS(this.p); this.p.m();
one or the other :: T tested by has isS :: if (this.p.isS() || this.p.has()) this.p.m();
of a deeper reference :: O.p tested by has :: if (this.o.p.has()) this.o.p.m();
of what the receiver is read from :: - :: if (this.o.has()) this.o.p.m();
of what the receiver is read from, after the if :: O.p :: if (this.o.has()) x(); this.o.p.m();
instanceof of what the receiver is read from :: - :: if (this.o instanceof S) this.o.p.m();
`,
  3,
);

// label :: the readings of every `.m()` in source order :: the class and what stands beside it
const CLASSES = rows(
  `
a private name :: T - :: class C { #p!: T; a() { this.#p.m(); } f() { if (this.#p instanceof S) this.#p.m(); } }
a parameter property :: T - :: class C { constructor(private p: T) {} a() { this.p.m(); } f() { if (isS(this.p)) this.p.m(); } }
a readonly parameter property, through a constant :: T - :: class C { constructor(readonly p: T) {} a() { this.p.m(); } f() { const ok = isS(this.p); if (ok) this.p.m(); } }
a static field :: T - :: class C { static p: T; static a() { this.p.m(); } static f() { if (this.p instanceof S) this.p.m(); } }
in a getter, a setter and the constructor :: - - - T :: class C { p!: T; get g() { if (!isS(this.p)) return 0; return this.p.m(); } set g(v: number) { assertS(this.p); this.p.m(); } constructor() { assertS(this.p); this.p.m(); } a() { this.p.m(); } }
a field only the base declares :: C.p - C.p_tested_by_has :: class C extends Base { a() { this.p.m(); } f() { if (this.p instanceof S) this.p.m(); } g() { if (this.p.has()) this.p.m(); } }
a field only the base declares, through a constant: readonly is not told :: - :: class C extends Base { f() { const ok = this.p instanceof S; if (ok) this.p.m(); } }
in an arrow that a method holds :: - T :: class C { p!: T; f() { const g = () => { if (this.p instanceof S) this.p.m(); this.p.m(); }; return g; } }
a nested class, tested inside :: T - :: class C { p!: T; f() { class D { p!: T; g() { assertS(this.p); } } this.p.m(); assertS(this.p); this.p.m(); return D; } }
a nested class, tested outside :: T :: class C { p!: T; f() { assertS(this.p); class D { p!: T; g() { this.p.m(); } } return D; } }
another name for this :: T - T :: class C { p!: T; f() { const self = this; self.p.m(); if (self.p instanceof S) self.p.m(); else self.p.m(); } }
another name for this, a test on this :: T :: class C { p!: T; f() { const self = this; if (this.p instanceof S) self.p.m(); } }
a constant of a deeper property, both readonly :: - :: class C { readonly q!: Q; f() { const ok = this.q.p instanceof S; if (ok) this.q.p.m(); } }
instanceof a parameter that has the type's name :: - :: class C { p!: T; f(T: typeof S) { if (this.p instanceof T) this.p.m(); } }
instanceof the type that the receiver is read from :: - :: class N extends T { d!: T; m(): number { return 3; } } class C { p!: N; f() { if (this.p.d instanceof N) this.p.d.m(); } }
a variable keeps its scope-wide rule :: - - :: function f(v: T) { v.m(); if (v instanceof S) return; v.m(); }
a member of a variable keeps its scope-wide rule :: - - :: function f(v: O) { v.p.m(); if (v.p instanceof S) return; v.p.m(); }
a variable's member test names the member, scope-wide :: T_tested_by_has T_tested_by_has :: function f(v: T) { v.m(); if (v.has()) x(); v.m(); }
two members test a variable :: T_tested_by_has_isS :: function f(v: T) { if (v.isS()) x(); if (v.has()) x(); v.m(); }
a member of a variable, member test :: O.p_tested_by_has :: function f(v: O) { if (v.p.has()) x(); v.p.m(); }
the result of a call, member test :: call_tested_by_has :: declare function make(): T; function f() { const v = make(); if (v.has()) x(); v.m(); }
`,
  3,
);

describe('a type test of this.P refuses the calls it holds at, and no other (BMO-270)', () => {
  it.each(FLOW)('%s', async (_label, expected, code = '') => {
    const found = await readingsOf(inClass(code));
    expect([found.slice(0, OTHER.length), found.at(-1)]).toEqual([OTHER, expected]);
  });

  it.each(UNTOLD)('refuses what the file does not tell: %s', async (_label, code = '') => {
    const found = await readingsOf(inClass(code));
    expect([found.slice(0, OTHER.length), found.at(-1)]).toEqual([OTHER, '-']);
  });

  // Already so before BMO-270.
  it.each([
    "if (typeof this.p === 'object') this.p.m();",
    "if ('z' in this.p) this.p.m();",
    'if (this.p === s) this.p.m();',
    'if (this.p) this.p.m();',
    'if (this.q instanceof S) this.p.m();',
    'this.p.has(); this.p.m();',
  ])('no test of this.p: %s', async (code) => {
    expect((await readingsOf(inClass(code))).at(-1)).toBe('T');
  });

  it.each(MEMBER_TESTS)('a member call that is a test: %s', async (_label, expected, code = '') => {
    const found = await readingsOf(inClass(code));
    expect([found.slice(0, OTHER.length), found.at(-1)]).toEqual([OTHER, expected]);
  });

  it.each(CLASSES)('%s', async (_label, expected = '', code = '') => {
    const found = await readingsOf(`import { Base } from './base';\n${HEAD}${code}\n`);
    expect(found.map((one) => one.replaceAll(' ', '_')).join(' ')).toBe(expected);
  });

  it('TSX: a test and its call in an element', async () => {
    const source =
      "import { T, S } from './t';\nclass C { p!: T; f() { return <a>{this.p instanceof S && this.p.m()}{this.p.m()}</a>; } }\n";
    const sites = (await extract(source, 'src/use.tsx')).refSites.filter(
      (site) => site.kind === 'call' && site.nameParts.at(-1) === 'm',
    );
    expect(sites.map(reading).toSorted()).toEqual(['-', 'T']);
  });

  it('a built-in receiver: a test refuses the calls it holds at, a member test none', async () => {
    const source = `${HEAD}class C { w = ''; a() { this.w.trim(); } f() { if (isS(this.w)) this.w.trim(); else this.w.trim(); } g() { if (this.w.includes('a')) this.w.trim(); } }\n`;
    expect(await readingsOf(source, 'trim')).toEqual(['String', '-', 'String', 'String']);
  });
});

// label :: member :: the type's body. TypeMember.thisGuard: what the member declares says `this is`.
const GUARDS = rows(
  `
a method :: isS :: class K { isS(): this is S { return true; } has(): boolean { return true; } }
an abstract method :: isS :: abstract class K { abstract isS(): this is S; abstract has(): boolean; }
a method signature :: isS :: interface K { isS(): this is S; has(): boolean }
a property signature :: isS :: interface K { isS: () => this is S; has: () => boolean }
a class field's type :: isS :: class K { isS!: () => this is S; has!: () => boolean }
the arrow function of a class field :: isS :: class K { isS = (): this is S => true; has = (): boolean => true }
a string name :: isS :: class K { 'isS'(): this is S { return true; } 'has'(): boolean { return true; } }
a guard of an inline type :: isS :: class K { isS(): this is { s: number } { return true; } }
a guard of an argument is none :: - :: class K { isS(v: unknown): v is S { return true; } }
a guard a parameter's type declares is none :: - :: class K { each(f: () => this is S): boolean { return true; } }
the words in a body are none :: - :: class K { has(): string { return 'this is S'; } }
`,
  3,
);

describe('TypeMember.thisGuard (BMO-270)', () => {
  it.each(GUARDS)('%s', async (_label, expected, code = '') => {
    const members = (await extract(`${code}\n`)).typeMembers ?? [];
    expect(members.length).toBeGreaterThan(0);
    expect(members.flatMap((m) => (m.thisGuard === true ? [m.name] : [])).join(' ') || '-').toBe(
      expected,
    );
  });
});
