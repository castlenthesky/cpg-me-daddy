// The TypeScript statement tier's accuracy oracle (L6.2b, BMO-159 phase 5; controller decisions 326 and
// 326d Q-A). A verification tool, never a gate: `bun run check` runs its fixture test
// (tools/ts-tier-oracle.test.mjs), not this tool over a workspace.
//
// usage: node tools/ts-tier-oracle.mjs <workspace> [--javascript] [--payload <graph.json>]
//
// --javascript (loop 13 decision 589) compares the workspace's .js, .mjs, .cjs and .jsx files instead of its
// TS and TSX ones, by the same rules read as `tsc --allowJs` reads the file (TypeScript-only syntax there is
// a parse error). What differs is JavaScript's: `require('m')` in a function, where `require` is Node's, is
// an IMPORT and no CALL (decision 338's F3, issue 126); a `using` in a nested function leaves its outer function's tier
// (the typescript grammar has no `using`, so in TypeScript it damages every function around it).
// One difference is the grammars' and not the tier's, counted on a line of its own, no diff: a statement with
// no `;` whose node ends after the comment that follows it takes the compiler's end, when only spaces and
// comments lie between (both languages).
//
// It indexes <workspace> with the built engine (memory store; run `bun run build` first), then rebuilds
// every TS and TSX METHOD's statement tier from the TypeScript COMPILER's AST: its own reading of each
// statement, its own CFG builder and its own CDG, independent of tree-sitter, of
// packages/extract/src/typescript-statements.ts and of packages/extract/src/cfg. The rules are the
// specification's: the L6 checkpoint Q1/Q2 (decisions 312, 314), decision 326 (the closed raises list,
// the statements with no node, closures, no tier) and 326b (a labelled empty statement), and the shape
// model build.ts documents (a frontier with targets, a finally copied per way in, CDG by the post-
// dominance frontier on the expanded CFG; computed here naively, with no dominator tree).
//
// Per METHOD, nested ones included (sprint N1, BMO-177; controller decisions 339 and 339b), it also
// compares the CALLs IN_SCOPE to it with the compiler's reading of its region: the named calls (and
// non-literal dynamic `import()` calls; BMO-221, decision 367) of its parameters (loop 13 decision 622: less
// their decorators) and its body, through inline arrows and function expressions, not into another owner (a function declaration, a function-valued const, a
// class member, an object-literal function member with a static key: A1, decision 415) or a class. An owner with no METHOD is a diff when it has no
// enclosing owner and is not inline, not in a block and not a class member, or is a named member of a class
// expression that no owner encloses (loop 13 decision 617), or when it has a span
// (not the spanless owner a class keeps for its other members) and the owner that holds it, or holds its
// class, has a METHOD (controller decision 399, BMO-181; loop 13, sprint 13R). Otherwise it
// is counted, under the first shape that applies: a class member with no METHOD, in an inline
// function at module level, in a block at module level, under a function with no METHOD. File-wide
// across TS/TSX files (BMO-221, decisions 366-368, 376), it also compares dynamic `import()` sites by
// (file, range, kind) (`import`, `import deferred`, `call dynamic`; empty/U+0000 literals excluded).
// Per METHOD, nested ones included (BMO-228, decision 396; it was counted "nested, not walked"
// before), it compares five sets: the tier's nodes, CFG (with kind), CDG, HAS_CALL and each node's
// closures; and whether the METHOD has a tier at all (a METHOD with no tier where the oracle gives
// one is a diff). It prints a per-construct summary and exits 1 on
// any diff, 0 on none, 2 on a usage or load error; a root that is missing, not a directory or
// unreadable, or one where no TS or TSX file is examined, is an error (2), never a zero diff
// (decision 346, sprint 9T). Nothing is listed apart: a missing HAS_CALL is always a diff, the CALL
// of `await f<T>(...)` included (BMO-175, read by the walker, decision 345).
// With --payload the graph is read from a file (an engine inspect payload, { nodes, edges }) instead
// of indexed: the fixture test plants diffs that way.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');
const SK = ts.SyntaxKind;

// ── the oracle: one source file's function-likes ──

class NoTier extends Error {}

/** A header that raises nothing and holds no call or closure. */
const plain = (at) => ({ at, raises: false, calls: [], closures: [] });
/** Sends a frontier item to each destination. */
const send = (p, dests) => {
  for (const d of dests) d(p);
};
/** Sends node `i`'s exception way to `exc` when its header raises. */
const raiseOf = (i, h, exc) => {
  if (h.raises) send([i, 'exception'], exc);
};
/** A destination that keeps what it is sent. */
const collect = (arr) => (p) => arr.push(p);

// REAL (A1, controller decision 415): the function an object-literal function member with a static
// key (an identifier, a string or a number) defines: a PropertyAssignment's initializer, once
// parentheses, `as` and `satisfies` are removed, when it is an arrow or a function expression; or a
// method or accessor of an object literal itself. Such a member is an owner of its own: its body's
// calls are its own and its tier is compared, and so are its parameters' (loop 13 decision 622). A
// computed key is none (undefined), and so is an empty string or one with an escape sequence (the
// extractor's static key is a string whose text is its value).
const STATIC_KEYS = new Set([SK.Identifier, SK.StringLiteral, SK.NumericLiteral]);
const VALUE_WRAPPERS = new Set([
  SK.ParenthesizedExpression,
  SK.AsExpression,
  SK.SatisfiesExpression,
]);
// REAL (loop 13 decision 628): what a call of `c` calls: `c` out of its parentheses and types, and the last value of
// a comma (ECMA-262 13.2.9.2, 13.16.1); `c` itself for `(0, eval)`, which is no direct eval (19.2.1.1).
const CALLEE_WRAPPERS = new Set([
  ...VALUE_WRAPPERS,
  SK.NonNullExpression,
  SK.TypeAssertionExpression,
  SK.ExpressionWithTypeArguments,
]);
function calledBy(c) {
  let e = c;
  let isLast = false;
  for (;;) {
    if (CALLEE_WRAPPERS.has(e.kind)) e = e.expression;
    else if (e.kind === SK.BinaryExpression && e.operatorToken.kind === SK.CommaToken) {
      isLast = true;
      e = e.right;
    } else return isLast && e.kind === SK.Identifier && e.text === 'eval' ? c : e;
  }
}
function inlineOwnerFunction(n, sf) {
  if (n.name === undefined || !STATIC_KEYS.has(n.name.kind)) return undefined;
  if (
    n.name.kind === SK.StringLiteral &&
    (n.name.text === '' || n.name.getText(sf).slice(1, -1) !== n.name.text)
  ) {
    return undefined;
  }
  if (n.kind === SK.PropertyAssignment) {
    let v = n.initializer;
    while (v !== undefined && VALUE_WRAPPERS.has(v.kind)) v = v.expression;
    return v !== undefined && (v.kind === SK.ArrowFunction || v.kind === SK.FunctionExpression)
      ? v
      : undefined;
  }
  const method =
    n.kind === SK.MethodDeclaration || n.kind === SK.GetAccessor || n.kind === SK.SetAccessor;
  return method && n.parent.kind === SK.ObjectLiteralExpression && n.body !== undefined
    ? n
    : undefined;
}

// REAL (A2a, controller decision 416): the function a call or `new` argument (an arrow or a function
// expression, through parentheses) or an IIFE defines, with its owner name: a named function
// expression's own name, else `$iife` for an IIFE, else `<callee>()` (the callee's last segment: a
// name, or a property access's name; `super` included). Such a function is an owner of its own, as
// an A1 member is. A callee with no plain last segment (`a[0](cb)`, `f()(cb)`, `this.#m(cb)`) gives
// none, as the extractor's: the function stays inline.
function callbackOwnerFunction(n, sf) {
  if (n.kind !== SK.ArrowFunction && n.kind !== SK.FunctionExpression) return undefined;
  let slot = n;
  while (slot.parent.kind === SK.ParenthesizedExpression) slot = slot.parent;
  const call = slot.parent;
  const own = n.name?.text;
  if (call.kind === SK.CallExpression && call.expression === slot) {
    return { fn: n, name: own ?? '$iife' };
  }
  if (
    (call.kind !== SK.CallExpression && call.kind !== SK.NewExpression) ||
    !(call.arguments ?? []).includes(slot)
  ) {
    return undefined;
  }
  const callee = calledBy(call.expression);
  const token =
    callee.kind === SK.Identifier || callee.kind === SK.SuperKeyword
      ? callee
      : callee.kind === SK.PropertyAccessExpression
        ? callee.name
        : undefined;
  // The extractor's test of the token's source text (an escape or a `#` name is none).
  const last = token?.getText(sf);
  if (last === undefined || !/^[\p{ID_Continue}$]+$/u.test(last)) return undefined;
  return { fn: n, name: own ?? `${last}()` };
}

// REAL (A2b, controller decision 417): the function `n` (an arrow or a function expression) defines
// when A2b names it by its slot, with its owner name: `$return` for a returned function (a return's
// value or an arrow's expression body, through parentheses and the arms of a `?:`, whose returner is
// an owner itself), the field's name for the field value of a top-level class declaration or of any class in
// an owner (loop 13 decision 591; through parentheses, `as` and `satisfies`; an identifier or `#` name), the attribute's name for a JSX
// attribute's `{fn}` (through parentheses), and the last segment for the right side of `path = fn`
// (through parentheses, `as` and `satisfies`; `path` a name, `this`, or a chain of plain property
// names on one). Such a function is an owner of its own, as an A2a callback is. Undefined otherwise.
const FUNCTION_KINDS = new Set([SK.ArrowFunction, SK.FunctionExpression]);

/** Whether a function that is an owner holds `n`, however deep. */
function isInOwner(n, sf) {
  for (let p = n.parent; p !== undefined; p = p.parent)
    if (ts.isFunctionLike(p) && isOwner(p, sf)) return true;
  return false;
}

/**
 * Whether the class `n`, in no owner, is walked where it stands (loop 13 decision 617): a class expression, the
 * unnamed class of `export default` too, but one in a class declared in a block, which no step walks.
 */
function isWalkedClassExpression(n) {
  if (n.kind === SK.ClassDeclaration && n.name !== undefined) return false;
  for (let at = n.parent; at.kind !== SK.SourceFile; at = at.parent) {
    if (at.kind === SK.ClassDeclaration && at.parent.kind !== SK.SourceFile) return false;
  }
  return true;
}

function valueOwnerFunction(n, sf) {
  if (!FUNCTION_KINDS.has(n.kind)) return undefined;
  const fn = { fn: n };
  // A returned function: parentheses and `?:` arms up to a return or an arrow's expression body.
  let slot = n;
  while (
    slot.parent.kind === SK.ParenthesizedExpression ||
    (slot.parent.kind === SK.ConditionalExpression && slot.parent.condition !== slot)
  ) {
    slot = slot.parent;
  }
  const holder = slot.parent;
  if (holder.kind === SK.ReturnStatement) {
    let returner = holder.parent;
    while (!ts.isFunctionLike(returner) && returner.kind !== SK.SourceFile)
      returner = returner.parent;
    return isOwner(returner, sf) ? { ...fn, name: '$return' } : undefined;
  }
  if (holder.kind === SK.ArrowFunction && holder.body === slot) {
    return isOwner(holder, sf) ? { ...fn, name: '$return' } : undefined;
  }
  // A JSX attribute's `{fn}`.
  slot = n;
  while (slot.parent.kind === SK.ParenthesizedExpression) slot = slot.parent;
  if (slot.parent.kind === SK.JsxExpression && slot.parent.parent.kind === SK.JsxAttribute) {
    const attr = slot.parent.parent;
    return attr.name.kind === SK.Identifier ? { ...fn, name: attr.name.text } : undefined;
  }
  // A class field's or an assignment's value.
  slot = n;
  while (VALUE_WRAPPERS.has(slot.parent.kind)) slot = slot.parent;
  const owner = slot.parent;
  if (owner.kind === SK.PropertyDeclaration && owner.initializer === slot) {
    const named = owner.name.kind === SK.Identifier || owner.name.kind === SK.PrivateIdentifier;
    const inClass = owner.parent;
    const isWalked =
      (inClass.kind === SK.ClassDeclaration && inClass.parent.kind === SK.SourceFile) ||
      isWalkedClassExpression(inClass) ||
      isInOwner(inClass, sf);
    return named && isWalked ? { ...fn, name: owner.name.text } : undefined;
  }
  if (
    owner.kind === SK.BinaryExpression &&
    owner.operatorToken.kind === SK.EqualsToken &&
    owner.right === slot
  ) {
    const last = assignedName(owner.left);
    return last === undefined ? undefined : { ...fn, name: last };
  }
  return undefined;
}

// The last segment of an assignment target that is a name, or a chain of property names on a name or
// `this`, a `#` name and a string that spells a name (`w['onload']`) included (controller decision
// 514); undefined for anything else (`el[k]`, `w['a b']`).
function assignedName(left) {
  if (left.kind === SK.Identifier) return left.text;
  if (left.kind === SK.ThisKeyword) return 'this';
  const name = left.kind === SK.PropertyAccessExpression ? left.name : left.argumentExpression;
  const named =
    left.kind === SK.PropertyAccessExpression ||
    (left.kind === SK.ElementAccessExpression &&
      name.kind === SK.StringLiteral &&
      /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(name.text));
  return named && assignedName(left.expression) !== undefined ? name.text : undefined;
}

// True when the function-like `f` (or a SourceFile: none) is an owner: a function declaration, a
// class member, an object-literal member (A1), a `const` declarator's function, or a callback
// (A2a) or A2b function itself. A return inside an inline function with no owner is its own.
function isOwner(f, sf) {
  switch (f.kind) {
    case SK.FunctionDeclaration:
    case SK.Constructor:
      return true;
    case SK.MethodDeclaration:
    case SK.GetAccessor:
    case SK.SetAccessor:
      return (
        f.parent.kind !== SK.ObjectLiteralExpression || inlineOwnerFunction(f, sf) !== undefined
      );
    case SK.ArrowFunction:
    case SK.FunctionExpression: {
      const p = f.parent;
      if (p.kind === SK.VariableDeclaration && p.initializer === f) {
        const l = p.parent;
        return (
          (l.flags & ts.NodeFlags.Const) !== 0 &&
          p.name.kind === SK.Identifier &&
          l.parent.kind === SK.VariableStatement
        );
      }
      let member = f;
      while (VALUE_WRAPPERS.has(member.parent.kind)) member = member.parent;
      if (
        member.parent.kind === SK.PropertyAssignment &&
        inlineOwnerFunction(member.parent, sf) === f
      ) {
        return true;
      }
      return valueOwnerFunction(f, sf) !== undefined || callbackOwnerFunction(f, sf) !== undefined;
    }
    default:
      return false;
  }
}

// REAL (A1; decisions 95, 215): true when `own` is an inline owner (an A1
// member or an A2a callback) and an UNKNOWN of the graph (`unknowns`, its file's ranges) lies inside
// the statement holding it (a statement of a block, else of the file), as the extractor scans no
// inline function in a statement it reports syntax errors for: it is counted, never a diff.
function inDamagedStatement(own, unknowns) {
  return own.statement !== undefined && unknowns.some((u) => within(u, own.statement));
}

const TS_FILE = /\.(?:ts|tsx|mts|cts)$/i;
const JS_FILE = /\.(?:js|jsx|mjs|cjs)$/i;

function typescriptSource(path, text, kind) {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  return { sf, syntaxErrors: sf.parseDiagnostics ?? [] };
}

/** A JavaScript file as `tsc --allowJs` reads it, TypeScript-only syntax reported as errors. */
function javascriptSource(path, text) {
  const kind = /x$/i.test(path) ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const options = { allowJs: true, noResolve: true, noLib: true, target: ts.ScriptTarget.Latest };
  const host = {
    getSourceFile: (name) => (name === path ? sf : undefined),
    getDefaultLibFileName: () => 'lib.d.ts',
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (name) => name === path,
    readFile: () => undefined,
    writeFile: () => {},
  };
  const program = ts.createProgram([path], options, host);
  return { sf, syntaxErrors: program.getSyntacticDiagnostics(sf) };
}

/** The names `require` goes by in a CommonJS file: `require` when it is free there. */
function requireNamesOf(sf) {
  const names = new Set();
  let bound = false;
  const esm = sf.statements.some(
    (s) =>
      s.kind === SK.ImportDeclaration ||
      s.kind === SK.ExportDeclaration ||
      s.kind === SK.ExportAssignment ||
      (ts.canHaveModifiers(s) &&
        (ts.getModifiers(s) ?? []).some((m) => m.kind === SK.ExportKeyword)),
  );
  const makers = new Set();
  for (const s of sf.statements) {
    if (s.kind !== SK.ImportDeclaration || !/^(?:node:)?module$/.test(s.moduleSpecifier.text))
      continue;
    const named = s.importClause?.namedBindings;
    if (named?.kind !== SK.NamedImports) continue;
    for (const e of named.elements)
      if ((e.propertyName ?? e.name).text === 'createRequire') makers.add(e.name.text);
  }
  for (const s of sf.statements) {
    if (s.kind !== SK.VariableStatement || !(s.declarationList.flags & ts.NodeFlags.Const))
      continue;
    for (const d of s.declarationList.declarations) {
      const call = d.initializer;
      if (d.name.kind !== SK.Identifier || call?.kind !== SK.CallExpression) continue;
      const maker = calledBy(call.expression);
      if (maker.kind === SK.Identifier && makers.has(maker.text)) names.add(d.name.text);
    }
  }
  const visit = (n) => {
    if (n.kind === SK.Identifier && n.text === 'require') {
      const p = n.parent;
      if (
        p.name === n &&
        p.kind !== SK.PropertyAccessExpression &&
        p.kind !== SK.PropertyAssignment &&
        p.kind !== SK.MethodDeclaration &&
        p.kind !== SK.PropertyDeclaration
      )
        bound = true;
      if (p.kind === SK.BinaryExpression && p.left === n && p.operatorToken.kind === SK.EqualsToken)
        bound = true;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!esm && !bound) names.add('require');
  return names;
}

/** Every function-like with a body in `text`, each with its tier or the reason it has none. */
export function oracleOf(path, text) {
  const js = JS_FILE.test(path);
  const tsx = /x$/i.test(path);
  const { sf, syntaxErrors } = js
    ? javascriptSource(path, text)
    : typescriptSource(path, text, tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const requireNames = js ? requireNamesOf(sf) : new Set();
  const pos = (offset) => {
    const lc = sf.getLineAndCharacterOfPosition(offset);
    return [lc.line + 1, lc.character];
  };
  const span = (n) => [...pos(n.getStart(sf, false)), ...pos(n.end)];

  // No tier: a parse diagnostic in the body; `using` anywhere in it (the grammar damages it wherever it
  // is); `with` or a namespace that is not `declare` among the function's own statements.
  function damaged(fn) {
    const lo = fn.body.pos;
    const hi = fn.body.end;
    for (const d of syntaxErrors) if (d.start >= lo && d.start < hi) return 'parse error';
    let why;
    const walk = (n, own) => {
      if (why) return;
      if (n.kind === SK.WithStatement && own) why = 'with';
      else if (
        (own || !js) &&
        n.kind === SK.VariableDeclarationList &&
        [ts.NodeFlags.Using, ts.NodeFlags.AwaitUsing].includes(n.flags & ts.NodeFlags.BlockScoped)
      )
        why = 'using';
      else if (
        n.kind === SK.ModuleDeclaration &&
        own &&
        !(n.modifiers ?? []).some((m) => m.kind === SK.DeclareKeyword)
      )
        why = 'namespace';
      const inner = own && !ts.isFunctionLike(n) && !ts.isClassLike(n);
      if (!why) ts.forEachChild(n, (c) => walk(c, inner));
    };
    ts.forEachChild(fn.body, (c) => walk(c, true));
    return why;
  }

  const strip = (e) => {
    while (e && e.kind === SK.ParenthesizedExpression) e = e.expression;
    return e;
  };
  // Raises (decision 326 Q2): every expression but the closed list may raise.
  function raises(e) {
    if (!e) return false;
    e = strip(e);
    switch (e.kind) {
      case SK.NumericLiteral:
      case SK.BigIntLiteral:
      case SK.StringLiteral:
      case SK.NoSubstitutionTemplateLiteral:
      case SK.TrueKeyword:
      case SK.FalseKeyword:
      case SK.NullKeyword:
      case SK.RegularExpressionLiteral:
      case SK.ArrowFunction:
      case SK.FunctionExpression:
        return false;
      case SK.ObjectLiteralExpression:
        return e.properties.some((p) => {
          if (p.kind === SK.PropertyAssignment)
            return (
              !(
                p.name.kind === SK.Identifier ||
                p.name.kind === SK.StringLiteral ||
                p.name.kind === SK.NumericLiteral
              ) || raises(p.initializer)
            );
          if (
            p.kind === SK.MethodDeclaration ||
            p.kind === SK.GetAccessor ||
            p.kind === SK.SetAccessor
          )
            return p.name.kind === SK.ComputedPropertyName;
          return true;
        });
      case SK.ArrayLiteralExpression:
        return e.elements.some(
          (x) => x.kind === SK.SpreadElement || (x.kind !== SK.OmittedExpression && raises(x)),
        );
      default:
        return true;
    }
  }

  // A literal condition's truth, by the language's own values; undefined when not a literal.
  function truth(e) {
    if (!e) return undefined;
    e = strip(e);
    switch (e.kind) {
      case SK.TrueKeyword:
      case SK.RegularExpressionLiteral:
        return true;
      case SK.FalseKeyword:
      case SK.NullKeyword:
        return false;
      case SK.NumericLiteral:
        return Number(e.text) !== 0;
      case SK.BigIntLiteral:
        return BigInt(e.text.replace(/n$/, '')) !== 0n;
      case SK.StringLiteral:
      case SK.NoSubstitutionTemplateLiteral:
        return e.text.length > 0;
      default:
        return undefined;
    }
  }

  // Calls: Pass B's CALL set (a named callee, see calledBy, or a non-literal dynamic `import()`; an
  // await of one is one CALL at the await; a tagged template), not entering a deferred body, a class,
  // a nested declaration or a const a METHOD is read from; an object method only through its computed
  // name; type nodes skipped. A literal or empty/U+0000 `import()` is never a CALL.
  function dynamicImportKind(n) {
    if (n.kind !== SK.CallExpression || n.expression.kind !== SK.ImportKeyword) return undefined;
    const first = n.arguments[0];
    if (first !== undefined && ts.isStringLiteralLike(first)) {
      const start = first.getStart(sf, false);
      const raw = first.end - start >= 2 ? sf.text.slice(start + 1, first.end - 1) : '';
      return raw.length === 0 || raw.includes('\u0000') ? 'empty' : 'import';
    }
    return 'call';
  }
  function namedCallee(callee) {
    const c = calledBy(callee);
    if (c.kind === SK.Identifier || c.kind === SK.SuperKeyword) return true;
    if (c.kind === SK.PropertyAccessExpression)
      return c.name.kind === SK.Identifier || c.name.kind === SK.PrivateIdentifier;
    return false;
  }
  // `require('m')` is the graph's IMPORT, never a CALL, in every function (issue 126).
  const isRequireCall = (n) => {
    if (n.kind !== SK.CallExpression) return false;
    const { questionDotToken, arguments: args } = n;
    const expression = calledBy(n.expression);
    return (
      questionDotToken === undefined &&
      expression.kind === SK.Identifier &&
      requireNames.has(expression.text) &&
      args.length === 1 &&
      args[0].kind === SK.StringLiteral
    );
  };
  // F3 (decision 338): alone in its statement it is the statement's node.
  const isRequireStatement = (s) =>
    s.kind === SK.ExpressionStatement && isRequireCall(s.expression);
  const isCall = (n) =>
    (!isRequireCall(n) &&
      (n.kind === SK.CallExpression || n.kind === SK.NewExpression) &&
      namedCallee(n.expression)) ||
    (n.kind === SK.TaggedTemplateExpression && namedCallee(n.tag)) ||
    dynamicImportKind(n) === 'call';
  const STOP = new Set([
    SK.ArrowFunction,
    SK.FunctionExpression,
    SK.ClassExpression,
    SK.ClassDeclaration,
    SK.FunctionDeclaration,
    SK.InterfaceDeclaration,
    SK.TypeAliasDeclaration,
    SK.EnumDeclaration,
    SK.ModuleDeclaration,
  ]);
  /** Whether the variable declaration `d` is a METHOD: a `const` name with a function for its value. */
  const isMethodConst = (d) =>
    d.kind === SK.VariableDeclaration &&
    d.parent.parent.kind === SK.VariableStatement &&
    (d.parent.flags & ts.NodeFlags.Const) !== 0 &&
    d.name.kind === SK.Identifier &&
    d.initializer !== undefined &&
    [SK.ArrowFunction, SK.FunctionExpression].includes(d.initializer.kind);
  function callsOf(parts) {
    const out = [];
    const visit = (n) => {
      if (!n) return;
      if (STOP.has(n.kind) || isMethodConst(n)) return;
      if (ts.isTypeNode(n) && n.kind !== SK.ExpressionWithTypeArguments) return;
      if (
        n.kind === SK.MethodDeclaration ||
        n.kind === SK.GetAccessor ||
        n.kind === SK.SetAccessor
      ) {
        if (n.name.kind === SK.ComputedPropertyName) visit(n.name);
        return;
      }
      if (
        n.kind === SK.AwaitExpression &&
        n.expression.kind === SK.CallExpression &&
        (namedCallee(n.expression.expression) || dynamicImportKind(n.expression) === 'call')
      ) {
        out.push(span(n));
        ts.forEachChild(n.expression, visit);
        return;
      }
      if (isCall(n)) out.push(span(n));
      ts.forEachChild(n, visit);
    };
    for (const p of parts) visit(p);
    return out;
  }

  // Closures (decision 326 Q4): an arrow, a function expression, an object's method or accessor, a
  // class body (from its `{`); a class's decorators and heritage are read first, in source order.
  function closuresOf(parts) {
    const out = [];
    const visit = (n) => {
      if (!n) return;
      if (n.kind === SK.ArrowFunction || n.kind === SK.FunctionExpression) {
        out.push(span(n));
        return;
      }
      if (
        (n.kind === SK.MethodDeclaration ||
          n.kind === SK.GetAccessor ||
          n.kind === SK.SetAccessor) &&
        n.parent.kind === SK.ObjectLiteralExpression
      ) {
        out.push(span(n));
        return;
      }
      if (n.kind === SK.ClassExpression || n.kind === SK.ClassDeclaration) {
        for (const m of n.modifiers ?? []) visit(m);
        for (const h of n.heritageClauses ?? []) visit(h);
        out.push([...pos(n.members.pos - 1), ...pos(n.end)]);
        return;
      }
      ts.forEachChild(n, visit);
    };
    for (const p of parts) visit(p);
    return out;
  }

  /** A class's computed member names: they run where the class stands (ECMA-262 15.7.14). */
  const computedNames = (n) =>
    n.members.map((m) => m.name).filter((name) => name?.kind === SK.ComputedPropertyName);

  // ── statements to shapes ──
  // A header's `at` is its node's whole range [line, col, line, col] (the stored node's range).
  const hdr = (node, r, parts, at) => ({
    at: at ?? span(node),
    raises: r,
    calls: callsOf(parts),
    closures: closuresOf(parts),
  });
  function noNode(s) {
    switch (s.kind) {
      case SK.EmptyStatement:
      case SK.FunctionDeclaration:
      case SK.InterfaceDeclaration:
      case SK.TypeAliasDeclaration:
        return true;
      case SK.EnumDeclaration:
        return (s.modifiers ?? []).some(
          (m) => m.kind === SK.ConstKeyword || m.kind === SK.DeclareKeyword,
        );
      case SK.ClassDeclaration:
      case SK.VariableStatement:
      case SK.ModuleDeclaration:
        return (s.modifiers ?? []).some((m) => m.kind === SK.DeclareKeyword);
      default:
        return false;
    }
  }
  const list = (s) =>
    (!s ? [] : s.kind === SK.Block ? [...s.statements] : [s]).filter((x) => !noNode(x));
  function declHeader(l, at) {
    const r = l.declarations.some((d) => d.name.kind !== SK.Identifier || raises(d.initializer));
    return hdr(
      l,
      r,
      l.declarations.flatMap((d) => [d.name, d.initializer]),
      at,
    );
  }
  /** The finally clause's range: from the `finally` keyword to the end of its block. */
  function finallyAnchor(t) {
    const head = sf.text.slice(t.getStart(sf), t.finallyBlock.getStart(sf));
    return [...pos(t.getStart(sf) + head.lastIndexOf('finally')), ...pos(t.finallyBlock.end)];
  }
  /** A classic for's declaration as tree-sitter holds it: through the `;` after it (an expression: its own). */
  const initRange = (n) => [...pos(n.getStart(sf, false)), ...pos(sf.text.indexOf(';', n.end) + 1)];
  function shape(s) {
    switch (s.kind) {
      case SK.ExpressionStatement:
        if (isRequireStatement(s))
          return { kind: 'import', h: { ...plain(span(s)), raises: true } };
        return {
          kind: 'statement',
          type: 'expression',
          h: hdr(s, raises(s.expression), [s.expression]),
        };
      case SK.VariableStatement:
        return { kind: 'statement', type: 'variable', h: declHeader(s.declarationList, span(s)) };
      case SK.ClassDeclaration:
        return {
          kind: 'statement',
          type: 'class',
          h: {
            at: span(s),
            raises: true,
            calls: callsOf(computedNames(s)),
            closures: closuresOf([s]),
          },
        };
      case SK.EnumDeclaration:
        return {
          kind: 'statement',
          type: 'enum',
          h: { at: span(s), raises: true, calls: [], closures: [] },
        };
      case SK.DebuggerStatement:
        return { kind: 'statement', type: 'debugger', h: plain(span(s)) };
      case SK.ReturnStatement:
        return { kind: 'return', h: hdr(s, raises(s.expression), [s.expression]) };
      case SK.ThrowStatement:
        return { kind: 'throw', h: hdr(s, true, [s.expression]) };
      case SK.BreakStatement:
      case SK.ContinueStatement:
        return {
          kind: s.kind === SK.BreakStatement ? 'break' : 'continue',
          h: plain(span(s)),
          label: s.label?.text,
        };
      case SK.IfStatement: {
        const branches = [];
        let cur = s;
        for (;;) {
          branches.push({
            h: hdr(cur, raises(cur.expression), [cur.expression]),
            truth: truth(cur.expression),
            body: list(cur.thenStatement),
          });
          const alt = cur.elseStatement;
          if (alt && alt.kind === SK.IfStatement) {
            cur = alt;
            continue;
          }
          return { kind: 'if', branches, orelse: list(alt) };
        }
      }
      case SK.WhileStatement:
      case SK.DoStatement:
        return {
          kind: s.kind === SK.WhileStatement ? 'while' : 'do',
          h: hdr(s, raises(s.expression), [s.expression]),
          truth: truth(s.expression),
          body: list(s.statement),
        };
      case SK.ForStatement: {
        const init =
          s.initializer === undefined
            ? undefined
            : ts.isVariableDeclarationList(s.initializer)
              ? { type: 'variable', h: declHeader(s.initializer, initRange(s.initializer)) }
              : {
                  type: 'expression',
                  h: hdr(s.initializer, raises(s.initializer), [s.initializer]),
                };
        const update = s.incrementor && {
          type: 'expression',
          h: hdr(s.incrementor, raises(s.incrementor), [s.incrementor]),
        };
        return {
          kind: 'for',
          h: hdr(s, raises(s.condition), [s.condition]),
          truth: s.condition === undefined ? true : truth(s.condition),
          init,
          update,
          body: list(s.statement),
        };
      }
      case SK.ForInStatement:
      case SK.ForOfStatement:
        return {
          kind: 'for',
          h: hdr(s, true, [s.initializer, s.expression]),
          body: list(s.statement),
        };
      case SK.SwitchStatement:
        return {
          kind: 'switch',
          h: hdr(s, raises(s.expression), [s.expression]),
          clauses: s.caseBlock.clauses.map((c) => ({
            isDefault: c.kind === SK.DefaultClause,
            h:
              c.kind === SK.DefaultClause
                ? plain(span(c))
                : hdr(c, raises(c.expression), [c.expression]),
            body: c.statements.filter((x) => !noNode(x)),
          })),
        };
      case SK.TryStatement: {
        const c = s.catchClause;
        const v = c?.variableDeclaration;
        return {
          kind: 'try',
          h: plain(span(s)),
          body: list(s.tryBlock),
          handler: c && {
            h: hdr(c, v !== undefined && v.name.kind !== SK.Identifier, v ? [v.name] : []),
            body: list(c.block),
          },
          final: s.finallyBlock && { h: plain(finallyAnchor(s)), body: list(s.finallyBlock) },
        };
      }
      case SK.LabeledStatement:
        return s.statement.kind === SK.EmptyStatement
          ? { kind: 'block', body: [] }
          : { kind: 'labeled', label: s.label.text, body: s.statement };
      case SK.Block:
        return { kind: 'block', body: list(s) };
      default:
        throw new NoTier(`unread ${SK[s.kind]}`);
    }
  }

  // ── the builder: one node per header (two fixed: METHOD 0, METHOD_RETURN 1), edges with kind ──
  function build(fn, expand) {
    const nodes = [
      ['METHOD', null, null],
      ['METHOD_RETURN', null, null],
    ];
    const meta = [null, null];
    const edges = new Map();
    const add = (label, sub, h) => {
      nodes.push([label, sub, h.at]);
      meta.push(h);
      return nodes.length - 1;
    };
    const edge = (a, b, k) => edges.set(`${a},${b},${k}`, [a, b, k]);
    const toNode = (i) => (p) => edge(p[0], i, p[1]);
    const make = (label, sub, h, fr, exc) => {
      const i = add(label, sub, h);
      for (const p of fr) edge(p[0], i, p[1]);
      raiseOf(i, h, exc);
      return i;
    };
    const runList = (stmts, fr, ctx) => {
      for (const s of stmts) fr = run(shape(s), fr, ctx);
      return fr;
    };
    function loopCtx(ctx, labels, breaks, back) {
      const brk = new Map(ctx.brk);
      brk.set('', [collect(breaks)]);
      const cont = new Map(ctx.cont);
      for (const l of ['', ...labels]) cont.set(l, [toNode(back)]);
      return { ...ctx, brk, cont };
    }
    function run(sh, fr, ctx, labels = []) {
      switch (sh.kind) {
        case 'statement':
          return [[make('STATEMENT', sh.type, sh.h, fr, ctx.exc), 'next']];
        case 'import':
          return [[make('IMPORT', null, sh.h, fr, ctx.exc), 'next']];
        case 'return':
          send([make('RETURN', null, sh.h, fr, ctx.exc), 'next'], ctx.ret);
          return [];
        case 'throw':
          send(
            [
              make('CONTROL_STRUCTURE', 'THROW', { ...sh.h, raises: false }, fr, ctx.exc),
              'exception',
            ],
            ctx.raise,
          );
          return [];
        case 'break':
        case 'continue': {
          const i = make('CONTROL_STRUCTURE', sh.kind.toUpperCase(), sh.h, fr, ctx.exc);
          const t = (sh.kind === 'break' ? ctx.brk : ctx.cont).get(sh.label ?? '');
          if (t) send([i, 'next'], t);
          return [];
        }
        case 'if': {
          const out = [];
          let inc = fr;
          sh.branches.forEach((b, k) => {
            const i = make('CONTROL_STRUCTURE', 'IF', b.h, inc, ctx.exc);
            out.push(...runList(b.body, b.truth === false ? [] : [[i, 'true']], ctx));
            const f = b.truth === true ? [] : [[i, 'false']];
            if (k === sh.branches.length - 1) out.push(...runList(sh.orelse, f, ctx));
            else inc = f;
          });
          return out;
        }
        case 'while':
        case 'do': {
          const isDo = sh.kind === 'do';
          const i = isDo
            ? add('CONTROL_STRUCTURE', 'DO', sh.h)
            : make('CONTROL_STRUCTURE', 'WHILE', sh.h, fr, ctx.exc);
          if (isDo) raiseOf(i, sh.h, ctx.exc);
          const breaks = [];
          const entry = sh.truth === false ? [] : [[i, 'true']];
          const out = runList(
            sh.body,
            isDo ? [...fr, ...entry] : entry,
            loopCtx(ctx, labels, breaks, i),
          );
          for (const p of out) edge(p[0], i, p[1]);
          return [...(sh.truth === true ? [] : [[i, 'false']]), ...breaks];
        }
        case 'for': {
          let entry = fr;
          if (sh.init) entry = [[make('STATEMENT', sh.init.type, sh.init.h, fr, ctx.exc), 'next']];
          const i = make('CONTROL_STRUCTURE', 'FOR', sh.h, entry, ctx.exc);
          const u = sh.update
            ? make('STATEMENT', sh.update.type, sh.update.h, [], ctx.exc)
            : undefined;
          const back = u ?? i;
          const breaks = [];
          const out = runList(
            sh.body,
            sh.truth === false ? [] : [[i, 'true']],
            loopCtx(ctx, labels, breaks, back),
          );
          for (const p of out) edge(p[0], back, p[1]);
          if (u !== undefined) edge(u, i, 'next');
          return [...(sh.truth === true ? [] : [[i, 'false']]), ...breaks];
        }
        case 'switch': {
          const i = make('CONTROL_STRUCTURE', 'SWITCH', sh.h, fr, ctx.exc);
          let way = [[i, 'next']];
          const at = new Map();
          for (const c of sh.clauses) {
            if (c.isDefault) continue;
            const k = make('CONTROL_STRUCTURE', 'CASE', c.h, way, ctx.exc);
            at.set(c, k);
            way = [[k, 'false']];
          }
          const breaks = [];
          const brk = new Map(ctx.brk);
          brk.set('', [collect(breaks)]);
          let prev = [];
          for (const c of sh.clauses)
            prev = runList(c.body, [...(at.has(c) ? [[at.get(c), 'true']] : way), ...prev], {
              ...ctx,
              brk,
            });
          return [...prev, ...breaks, ...(sh.clauses.some((c) => c.isDefault) ? [] : way)];
        }
        case 'labeled': {
          const breaks = [];
          const brk = new Map(ctx.brk);
          brk.set(sh.label, [collect(breaks)]);
          return [...run(shape(sh.body), fr, { ...ctx, brk }, [...labels, sh.label]), ...breaks];
        }
        case 'block':
          return runList(sh.body, fr, ctx);
        case 'try':
          return runTry(sh, fr, ctx);
        default:
          throw new Error(sh.kind);
      }
    }
    function runTry(sh, fr, ctx) {
      const t = make('CONTROL_STRUCTURE', 'TRY', sh.h, fr, ctx.exc);
      const c = sh.handler ? add('CONTROL_STRUCTURE', 'CATCH', sh.handler.h) : undefined;
      let inner = ctx;
      let fin;
      if (sh.final) {
        fin = { ways: [], copies: new Map() };
        fin.copy = (way) => {
          const key = expand ? way : '*';
          if (!fin.copies.has(key))
            fin.copies.set(key, add('CONTROL_STRUCTURE', 'FINALLY', sh.final.h));
          return fin.copies.get(key);
        };
        const lead = (way) => (p) => {
          edge(p[0], fin.copy(way), p[1]);
          if (!fin.ways.includes(way)) fin.ways.push(way);
        };
        const per = (kind, m) => new Map([...m.keys()].map((l) => [l, [lead(`${kind}:${l}`)]]));
        inner = {
          exc: [lead('exception')],
          raise: [lead('exception')],
          ret: [lead('return')],
          brk: per('break', ctx.brk),
          cont: per('continue', ctx.cont),
        };
      }
      const bodyCtx = c === undefined ? inner : { ...inner, exc: [toNode(c)], raise: [toNode(c)] };
      const bodyOut = runList(sh.body, [[t, 'next']], bodyCtx);
      let handlerOut = [];
      if (c !== undefined) {
        raiseOf(c, sh.handler.h, inner.exc);
        handlerOut = runList(sh.handler.body, [[c, 'true']], inner);
      }
      const normal = [...bodyOut, ...handlerOut];
      if (!fin) return normal;
      for (const p of normal) {
        edge(p[0], fin.copy('normal'), p[1]);
        if (!fin.ways.includes('normal')) fin.ways.push('normal');
      }
      if (fin.copies.size === 0) fin.copy('normal');
      const out = [];
      for (const [key, at] of fin.copies) {
        const ways = expand ? (fin.ways.includes(key) ? [key] : []) : fin.ways;
        const fo = runList(sh.final.body, [[at, 'next']], ctx);
        for (const w of ways) {
          if (w === 'normal') {
            out.push(...fo);
            continue;
          }
          let dests;
          if (w === 'exception') dests = ctx.raise;
          else if (w === 'return') dests = ctx.ret;
          else {
            const cut = w.indexOf(':');
            dests = (w.slice(0, cut) === 'break' ? ctx.brk : ctx.cont).get(w.slice(cut + 1));
          }
          if (dests) for (const p of fo) send(p, dests);
        }
      }
      return out;
    }

    const exit = toNode(1);
    const rootCtx = { exc: [], raise: [exit], ret: [exit], brk: new Map(), cont: new Map() };
    const body = fn.body;
    const out =
      body.kind === SK.Block
        ? runList(list(body), [[0, 'next']], rootCtx)
        : run({ kind: 'return', h: hdr(body, raises(body), [body]) }, [[0, 'next']], rootCtx);
    for (const p of out) edge(p[0], 1, p[1]);
    return { nodes, meta, edges: [...edges.values()] };
  }

  const fns = [];
  const collectFns = (n) => {
    if ((ts.isFunctionLike(n) || ts.isClassStaticBlockDeclaration(n)) && n.body) fns.push(n);
    ts.forEachChild(n, collectFns);
  };
  collectFns(sf);

  // Region owners (sprint N1, decisions 339 and 339b): each owner's named calls, read top-down from
  // the compiler's AST. An owner is a function declaration with a body, a function-valued const, a
  // class member with a body; a class nested in an owner adds one owner with no span for its other
  // members. An owner's calls are its parameters' and its body's, through arrows, function expressions and object
  // methods, never into another owner, a class, a type or a type node.
  const owners = [];
  const topDynamics = [];
  // A2a (decision 416): the calls of inline functions at module level that no owner holds (an array
  // element's, say), counted under `in an inline function at module level`, never a diff.
  let topInlineCalls = 0;
  const addCall = (cur, inl, range) => {
    if (cur !== null) cur.calls.push(range);
    else if (cur === null && inl) topInlineCalls += 1;
  };
  const bodies = new Map();
  const CLASS_MEMBER_OWNERS = new Set([
    SK.MethodDeclaration,
    SK.Constructor,
    SK.GetAccessor,
    SK.SetAccessor,
  ]);
  const SKIPPED = new Set([
    SK.InterfaceDeclaration,
    SK.TypeAliasDeclaration,
    SK.EnumDeclaration,
    SK.ModuleDeclaration,
  ]);
  function addOwner(node, spanNode, name, body, cur, inl, extra) {
    const rec = {
      span: spanNode === null ? null : span(spanNode),
      name,
      line: pos(node.getStart(sf, false))[0],
      calls: [],
      dynamics: [],
      enclosing: cur,
      ctx: {
        inline: inl,
        inBlock:
          extra.inBlock ??
          (node.parent.kind !== SK.SourceFile && (cur === null || node.parent !== bodies.get(cur))),
        depth: cur === null ? 0 : cur.ctx.depth + 1,
        classMember: extra.classMember === true,
        owed: extra.owed === true,
      },
    };
    if (extra.inlineOwner === true) {
      let stmt = node;
      while (stmt.parent.kind !== SK.Block && stmt.parent.kind !== SK.SourceFile)
        stmt = stmt.parent;
      rec.statement = span(stmt);
    }
    bodies.set(rec, body);
    owners.push(rec);
    return rec;
  }
  const recordDynamic = (cur, range, kind) => {
    (cur === null ? topDynamics : cur.dynamics).push({ span: range, kind });
  };
  /** An owner's calls are those of its parameters (loop 13 decision 622), less their decorators, and its body. */
  const walkFunction = (fn, rec) => {
    for (const { name, initializer } of fn.parameters) {
      walkOwned(name, rec, false, true);
      walkOwned(initializer, rec, false, true);
    }
    walkOwned(fn.body, rec, false, true);
  };
  function walkOwned(n, cur, inl, def) {
    if (!n) return;
    if (SKIPPED.has(n.kind) || isRequireStatement(n)) return;
    if (ts.isTypeNode(n) && n.kind !== SK.ExpressionWithTypeArguments) return;
    if (n.kind === SK.FunctionDeclaration) {
      if (n.body === undefined) return;
      walkFunction(n, addOwner(n, n, n.name?.text ?? 'default', n.body, cur, inl, {}));
      return;
    }
    if (isMethodConst(n)) {
      const { name, initializer: init, parent } = n;
      walkFunction(init, addOwner(parent.parent, init, name.text, init.body, cur, inl, {}));
      return;
    }
    if (n.kind === SK.ClassDeclaration || n.kind === SK.ClassExpression) {
      const rest =
        cur === null
          ? null
          : addOwner(n, null, n.name?.text ?? 'class', n, cur, inl, {
              classMember: true,
              inBlock: false,
            });
      const isWalked = cur === null && isWalkedClassExpression(n);
      for (const name of computedNames(n)) walkOwned(name, cur, inl, def);
      for (const m of n.members) {
        if (CLASS_MEMBER_OWNERS.has(m.kind) && m.body !== undefined) {
          const isNamed =
            m.kind === SK.Constructor ||
            m.name.kind === SK.Identifier ||
            m.name.kind === SK.PrivateIdentifier;
          const name = m.kind === SK.Constructor ? 'constructor' : m.name.getText(sf);
          const rec = addOwner(m, m, name, m.body, cur, inl, {
            classMember: true,
            inBlock: false,
            owed: isWalked && isNamed,
            inlineOwner: isWalked,
          });
          walkFunction(m, rec);
        } else {
          ts.forEachChild(m, (c) => {
            if (c.kind !== SK.ComputedPropertyName) walkOwned(c, rest, false, def);
          });
        }
      }
      return;
    }
    // A2b (decision 417): a returned, class-field, JSX-attribute or assigned function, else a callback.
    const valued = valueOwnerFunction(n, sf);
    const callback = valued ?? callbackOwnerFunction(n, sf);
    if (callback !== undefined) {
      const rec = addOwner(callback.fn, callback.fn, callback.name, callback.fn.body, cur, inl, {
        inBlock: false,
        inlineOwner: true,
      });
      walkFunction(callback.fn, rec);
      return;
    }
    const inlineFn = inlineOwnerFunction(n, sf);
    if (inlineFn !== undefined) {
      // Never "in a block": a module-level member with no METHOD is a diff, as a declaration is.
      const rec = addOwner(n, inlineFn, n.name.text, inlineFn.body, cur, inl, {
        inBlock: false,
        inlineOwner: true,
      });
      walkFunction(inlineFn, rec);
      return;
    }
    if (
      n.kind === SK.MethodDeclaration ||
      n.kind === SK.GetAccessor ||
      n.kind === SK.SetAccessor ||
      n.kind === SK.ArrowFunction ||
      n.kind === SK.FunctionExpression
    ) {
      ts.forEachChild(n, (c) => walkOwned(c, cur, true, true));
      return;
    }
    if (n.kind === SK.AwaitExpression && n.expression.kind === SK.CallExpression) {
      const dk = dynamicImportKind(n.expression);
      if (dk === 'call') {
        const range = span(n);
        addCall(cur, inl, range);
        recordDynamic(cur, range, 'call dynamic');
        ts.forEachChild(n.expression, (c) => walkOwned(c, cur, inl, def));
        return;
      }
      if (dk === undefined && namedCallee(n.expression.expression)) {
        addCall(cur, inl, span(n));
        ts.forEachChild(n.expression, (c) => walkOwned(c, cur, inl, def));
        return;
      }
    }
    const dk = dynamicImportKind(n);
    if (dk === 'import') {
      recordDynamic(cur, span(n), def ? 'import deferred' : 'import');
      ts.forEachChild(n, (c) => walkOwned(c, cur, inl, def));
      return;
    }
    if (dk === 'call') {
      const range = span(n);
      addCall(cur, inl, range);
      recordDynamic(cur, range, 'call dynamic');
      ts.forEachChild(n, (c) => walkOwned(c, cur, inl, def));
      return;
    }
    if (dk === 'empty') {
      ts.forEachChild(n, (c) => walkOwned(c, cur, inl, def));
      return;
    }
    if (isCall(n)) addCall(cur, inl, span(n));
    ts.forEachChild(n, (c) => walkOwned(c, cur, inl, def));
  }
  walkOwned(sf, null, false, false);
  return {
    text,
    owners,
    topDynamics,
    topInlineCalls,
    functions: fns.map((fn) => {
      const rec = { span: span(fn) };
      try {
        const why = damaged(fn);
        if (why) throw new NoTier(why);
        const g = build(fn, false);
        rec.tier = true;
        rec.nodes = g.nodes;
        rec.edges = g.edges.map(([a, b, k]) => [g.nodes[a], g.nodes[b], k]);
        rec.cdg = cdgOf(build(fn, true));
        rec.calls = g.nodes.flatMap((n, i) =>
          g.meta[i]?.calls.length ? [[n, g.meta[i].calls]] : [],
        );
        rec.closures = g.nodes.flatMap((n, i) =>
          g.meta[i]?.closures.length ? [[n, g.meta[i].closures]] : [],
        );
      } catch (e) {
        if (!(e instanceof NoTier)) throw e;
        rec.tier = e.message;
      }
      return rec;
    }),
  };
}

/**
 * CDG on the expanded CFG: Y depends on X when a copy of X has two successors that reach the exit, one
 * from which every path meets a copy of Y and one from which some path meets none (each node keyed by
 * its label, kind and position, so a finally's copies are one node).
 */
function cdgOf(x) {
  const n = x.nodes.length;
  const succ = Array.from({ length: n }, () => new Set());
  const pred = Array.from({ length: n }, () => new Set());
  for (const [a, b] of x.edges) {
    succ[a].add(b);
    pred[b].add(a);
  }
  const reachBack = (skip) => {
    const seen = new Set([1]);
    const stack = [1];
    while (stack.length) {
      for (const p of pred[stack.pop()]) {
        if (!seen.has(p) && !skip(p)) {
          seen.add(p);
          stack.push(p);
        }
      }
    }
    return seen;
  };
  const reaches = reachBack(() => false);
  const origins = new Map();
  x.nodes.forEach((node, i) => {
    const k = JSON.stringify(node);
    if (!origins.has(k)) origins.set(k, []);
    origins.get(k).push(i);
  });
  const out = new Set();
  for (const [k, copies] of origins) {
    if (copies.includes(0) || copies.includes(1)) continue;
    const these = new Set(copies);
    const avoid = reachBack((p) => these.has(p));
    for (let i = 0; i < n; i++) {
      const ss = [...succ[i]].filter((s) => reaches.has(s));
      if (ss.length >= 2 && ss.some((s) => !avoid.has(s)) && ss.some((s) => avoid.has(s)))
        out.add(JSON.stringify([x.nodes[i], JSON.parse(k)]));
    }
  }
  return [...out].map((s) => JSON.parse(s));
}

// ── the comparison ──

const TIER = new Set(['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'METHOD_RETURN', 'IMPORT']);
const rangeOf = (s) => s.split('-').flatMap((p) => p.split(':').map(Number));
const within = (a, b) =>
  (a[0] > b[0] || (a[0] === b[0] && a[1] >= b[1])) &&
  (a[2] < b[2] || (a[2] === b[2] && a[3] <= b[3]));
const size = (s) => (s[2] - s[0]) * 1e6 + (s[3] - s[1]);
const cmpDyn = (a, b) =>
  a[0] < b[0]
    ? -1
    : a[0] > b[0]
      ? 1
      : a[1][0] - b[1][0] ||
        a[1][1] - b[1][1] ||
        a[1][2] - b[1][2] ||
        a[1][3] - b[1][3] ||
        (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);

/** Compares `payload` ({ nodes, edges }) with the oracle over the TS/TSX (or JavaScript) files under `root`. */
export function compare(root, payload, { javascript = false } = {}) {
  const FILE = javascript ? JS_FILE : TS_FILE;
  const languages = javascript ? ['javascript'] : ['typescript', 'tsx'];
  const nodes = new Map(payload.nodes.map((n) => [n.id, n]));
  const oracle = new Map();
  const files = payload.nodes.filter(
    (n) => n.type === 'FILE' && languages.includes(n.data?.language),
  );
  for (const f of files) {
    const path = f.data.path;
    oracle.set(path, oracleOf(path, readFileSync(join(root, path), 'utf8')));
  }
  // The grammars end a statement with no `;` after the comments that follow it on its line. The key of
  // such a node takes the compiler's end, when only spaces and comments lie between: counted, no diff.
  const ends = new Map();
  for (const [file, found] of oracle)
    for (const [label, sub, at] of found.functions.flatMap((f) => (f.tier === true ? f.nodes : [])))
      if (at !== null) ends.set(JSON.stringify([file, label, sub, at[0], at[1]]), at);
  const lineStarts = new Map();
  const offsetOf = (file, line, column) => {
    if (!lineStarts.has(file)) lineStarts.set(file, ts.computeLineStarts(oracle.get(file).text));
    return lineStarts.get(file)[line - 1] + column;
  };
  const trailing = new Set();
  const codeRange = (n, sub) => {
    const range = rangeOf(n.data.range);
    const file = n.data.file;
    const at = ends.get(JSON.stringify([file, n.type, sub, range[0], range[1]]));
    if (at === undefined || at.join() === range.join() || !within(at, range)) return range;
    const { text } = oracle.get(file);
    const end = offsetOf(file, range[2], range[3]);
    const codeEnd = offsetOf(file, at[2], at[3]);
    const gap = text.slice(codeEnd, end);
    if (text[codeEnd - 1] === ';') return range;
    if (ts.skipTrivia(`${gap}\n;`, 0) !== gap.length + 1) return range;
    trailing.add(n.id);
    return at;
  };
  // A tier node's key: label, statement or control-structure type, whole range. A METHOD_RETURN's range
  // must be its METHOD's (emit.ts): its key is the oracle's [METHOD_RETURN, null, null] only then.
  const key = (id) => {
    const n = nodes.get(id);
    if (n.type === 'METHOD') return JSON.stringify([n.type, null, null]);
    if (n.type === 'METHOD_RETURN') {
      const method = nodes.get(owner.get(id) ?? '');
      const same = method !== undefined && method.data?.range === n.data?.range;
      return JSON.stringify([n.type, null, same ? null : rangeOf(n.data?.range ?? '')]);
    }
    const d = n.data ?? {};
    const sub = d.statement_type ?? d.control_structure_type ?? null;
    return JSON.stringify([n.type, sub, codeRange(n, sub)]);
  };
  const owner = new Map();
  const members = new Map();
  for (const e of payload.edges) {
    if (e.type !== 'CONTAINS' || nodes.get(e.source)?.type !== 'METHOD') continue;
    if (!TIER.has(nodes.get(e.target)?.type)) continue;
    owner.set(e.target, e.source);
    if (!members.has(e.source)) members.set(e.source, []);
    members.get(e.source).push(e.target);
  }
  const per = new Map();
  const put = (dim, method, item) => {
    const k = `${dim}|${method}`;
    if (!per.has(k)) per.set(k, new Set());
    per.get(k).add(JSON.stringify(item));
  };
  for (const e of payload.edges) {
    const from =
      owner.get(e.source) ?? (nodes.get(e.source)?.type === 'METHOD' ? e.source : undefined);
    if (from === undefined) continue;
    if (e.type === 'CFG')
      put('CFG', from, [JSON.parse(key(e.source)), JSON.parse(key(e.target)), e.data?.kind]);
    else if (e.type === 'CDG')
      put('CDG', from, [JSON.parse(key(e.source)), JSON.parse(key(e.target))]);
    else if (e.type === 'HAS_CALL' && nodes.has(e.target))
      put('HAS_CALL', from, [JSON.parse(key(e.source)), rangeOf(nodes.get(e.target).data.range)]);
  }

  const methods = [...nodes.values()].filter(
    (n) => n.type === 'METHOD' && FILE.test(n.data?.file ?? '') && oracle.has(n.data.file),
  );

  const s = {
    language: javascript ? 'JavaScript' : 'TS/TSX',
    files: oracle.size,
    methods: 0,
    compared: 0,
    zeroDiff: 0,
    noTierBoth: 0,
    noBody: 0,
    sizes: {},
    diffs: [],
    constructs: {},
    calls: { graph: 0, oracle: 0 },
    dynamic: { graph: 0, oracle: 0 },
    callGaps: {},
  };
  const callsIn = new Map();
  for (const e of payload.edges) {
    const from = nodes.get(e.source);
    if (e.type !== 'IN_SCOPE' || from?.type !== 'CALL') continue;
    if (!callsIn.has(e.target)) callsIn.set(e.target, new Set());
    callsIn.get(e.target).add(JSON.stringify(rangeOf(from.data.range)));
  }
  const matched = new Set();
  const tally = (dim, side, n) => {
    s.sizes[dim] ??= { graph: 0, oracle: 0 };
    s.sizes[dim][side] += n;
  };
  for (const m of methods) {
    s.methods += 1;
    const file = m.data.file;
    const range = rangeOf(m.data.range);
    const where = `${file}:${range[0]} ${m.data.name}`;
    const found = oracle.get(file);
    const cands = found.functions.filter((r) => within(r.span, range));
    if (cands.length === 0) {
      s.noBody += 1;
      continue;
    }
    const o = cands.reduce((a, b) => (size(b.span) > size(a.span) ? b : a));
    const own = found.owners.find((x) => x.span !== null && x.span.join() === o.span.join());
    if (own !== undefined) {
      matched.add(own);
      const wantCalls = new Set(own.calls.map((x) => JSON.stringify(x)));
      const gotCalls = callsIn.get(m.id) ?? new Set();
      s.calls.graph += gotCalls.size;
      s.calls.oracle += wantCalls.size;
      const extra = [...gotCalls].filter((x) => !wantCalls.has(x)).length;
      const missing = [...wantCalls].filter((x) => !gotCalls.has(x)).length;
      if (extra > 0 || missing > 0)
        s.diffs.push(`${where}: CALL (${extra} graph only, ${missing} oracle only)`);
    }
    const tiered = members.has(m.id);
    if (o.tier !== true) {
      if (tiered) s.diffs.push(`${where}: a tier, the oracle none (${o.tier})`);
      else s.noTierBoth += 1;
      continue;
    }
    if (!tiered) {
      s.diffs.push(`${where}: no tier, the oracle one`);
      continue;
    }
    s.compared += 1;
    const want = {
      nodes: new Set(o.nodes.slice(1).map((x) => JSON.stringify(x))),
      CFG: new Set(o.edges.map((x) => JSON.stringify(x))),
      CDG: new Set(o.cdg.map((x) => JSON.stringify(x))),
      HAS_CALL: new Set(o.calls.flatMap(([nd, cs]) => cs.map((c) => JSON.stringify([nd, c])))),
      closures: new Set(o.closures.flatMap(([nd, cs]) => cs.map((c) => JSON.stringify([nd, c])))),
    };
    const got = {
      nodes: new Set(members.get(m.id).map(key)),
      CFG: per.get(`CFG|${m.id}`) ?? new Set(),
      CDG: per.get(`CDG|${m.id}`) ?? new Set(),
      HAS_CALL: per.get(`HAS_CALL|${m.id}`) ?? new Set(),
      closures: new Set(
        members
          .get(m.id)
          .flatMap((id) =>
            (nodes.get(id).data?.closures ?? []).map((c) =>
              JSON.stringify([JSON.parse(key(id)), rangeOf(c)]),
            ),
          ),
      ),
    };
    let differs = false;
    for (const dim of Object.keys(want)) {
      tally(dim, 'graph', got[dim].size);
      tally(dim, 'oracle', want[dim].size);
      const extra = [...got[dim]].filter((x) => !want[dim].has(x));
      const missing = [...want[dim]].filter((x) => !got[dim].has(x));
      if (extra.length === 0 && missing.length === 0) continue;
      differs = true;
      /** Counts each item of one side by its construct (the sub-kinds of its nodes, in order). */
      const blame = (side, items) => {
        for (const it of items) {
          const subs = JSON.parse(it)
            .filter((p) => Array.isArray(p) && typeof p[0] === 'string')
            .map((p) => String(p[1] ?? p[0]));
          const c = `${dim} ${side} ${subs.join('>')}`;
          s.constructs[c] = (s.constructs[c] ?? 0) + 1;
        }
      };
      blame('graph only', extra);
      blame('oracle only', missing);
      s.diffs.push(`${where}: ${dim} (${extra.length} graph only, ${missing.length} oracle only)`);
    }
    if (!differs) s.zeroDiff += 1;
  }
  const oracleDyn = new Set();
  const addOracleDyn = (file, list) => {
    for (const d of list) oracleDyn.add(JSON.stringify([file, d.span, d.kind]));
  };
  const unknownsOf = new Map();
  for (const n of nodes.values()) {
    if (n.type !== 'UNKNOWN' || typeof n.data?.range !== 'string') continue;
    if (!unknownsOf.has(n.data.file)) unknownsOf.set(n.data.file, []);
    unknownsOf.get(n.data.file).push(rangeOf(n.data.range));
  }
  for (const [file, found] of oracle) {
    addOracleDyn(file, found.topDynamics);
    if (found.topInlineCalls > 0) {
      const shape = 'in an inline function at module level';
      s.callGaps[shape] = (s.callGaps[shape] ?? 0) + found.topInlineCalls;
    }
    for (const own of found.owners) {
      if (matched.has(own)) {
        addOracleDyn(file, own.dynamics);
        continue;
      }
      if (inDamagedStatement(own, unknownsOf.get(file) ?? [])) {
        const shape = 'in a statement with syntax errors';
        if (own.calls.length > 0) s.callGaps[shape] = (s.callGaps[shape] ?? 0) + own.calls.length;
        continue;
      }
      const { classMember, inline, inBlock, owed } = own.ctx;
      // A class keeps a spanless owner for its fields: what holds a field's function is what holds the class.
      let holder = own.enclosing;
      while (holder !== null && holder.span === null) holder = holder.enclosing;
      // Controller decision 399 (BMO-181): a diff when the owner is a module-level declaration the
      // walker already owes a METHOD, or a spanned owner in one that has one (a class expression's member
      // too: loop 13, sprint 13R). Everything else is counted, first shape that applies.
      const diff =
        owed ||
        (own.enclosing === null && !inline && !inBlock && !classMember) ||
        (own.span !== null && holder !== null && matched.has(holder));
      if (diff) {
        addOracleDyn(file, own.dynamics);
        s.diffs.push(
          `${file}:${own.line} ${own.name}: no METHOD (${own.calls.length} calls oracle only)`,
        );
        continue;
      }
      const shape =
        classMember || own.span === null
          ? 'a class member with no METHOD'
          : own.enclosing === null && inline
            ? 'in an inline function at module level'
            : own.enclosing === null
              ? 'in a block at module level'
              : 'under a function with no METHOD';
      const gapCount =
        own.calls.length + own.dynamics.filter((d) => d.kind !== 'call dynamic').length;
      if (gapCount > 0) s.callGaps[shape] = (s.callGaps[shape] ?? 0) + gapCount;
    }
  }
  s.trailingComments = trailing.size;
  const graphDyn = new Set();
  for (const n of nodes.values()) {
    const file = n.data?.file;
    if (file === undefined || !FILE.test(file) || !oracle.has(file)) continue;
    if (n.type === 'IMPORT' && n.data?.is_dynamic === true) {
      const kind = n.data?.is_deferred === true ? 'import deferred' : 'import';
      graphDyn.add(JSON.stringify([file, rangeOf(n.data.range), kind]));
    } else if (
      n.type === 'CALL' &&
      n.data?.callee_name === 'import' &&
      n.data?.resolution_status === 'dynamic'
    ) {
      graphDyn.add(JSON.stringify([file, rangeOf(n.data.range), 'call dynamic']));
    }
  }
  s.dynamic.graph = graphDyn.size;
  s.dynamic.oracle = oracleDyn.size;
  const dynBlame = (side, items) => {
    for (const [file, range, kind] of items.map((x) => JSON.parse(x)).toSorted(cmpDyn)) {
      const c = `DYNAMIC ${side} ${kind}`;
      s.constructs[c] = (s.constructs[c] ?? 0) + 1;
      s.diffs.push(`${file}:${range[0]}:${range[1]} ${c}`);
    }
  };
  dynBlame(
    'graph only',
    [...graphDyn].filter((x) => !oracleDyn.has(x)),
  );
  dynBlame(
    'oracle only',
    [...oracleDyn].filter((x) => !graphDyn.has(x)),
  );
  return s;
}

/** The summary's lines. */
export function summaryLines(root, s) {
  const lines = [
    `ts-tier-oracle: ${root}`,
    `METHODs: ${s.methods} ${s.language}; ${s.compared} compared, ${s.zeroDiff} at zero diff; ${s.noTierBoth} with no tier by both; ${s.noBody} with no body`,
  ];
  for (const [dim, n] of Object.entries(s.sizes))
    lines.push(`${dim}: graph ${n.graph}, oracle ${n.oracle}`);
  lines.push(
    `CALLs (per METHOD, nested included): graph ${s.calls.graph}, oracle ${s.calls.oracle}`,
  );
  lines.push(`dynamic import() sites: graph ${s.dynamic.graph}, oracle ${s.dynamic.oracle}`);
  const constructs = Object.entries(s.constructs).toSorted(([a], [b]) => (a < b ? -1 : 1));
  for (const [c, n] of constructs) lines.push(`diff ${c}: ${n}`);
  for (const d of s.diffs) lines.push(`diff at ${d}`);
  const shapes = Object.entries(s.callGaps).toSorted(([a], [b]) => (a < b ? -1 : 1));
  const total = shapes.reduce((sum, [, n]) => sum + n, 0);
  lines.push(
    `calls in no METHOD (counted, not a diff): ${total}${shapes.length ? `: ${shapes.map(([k, n]) => `${k} ${n}`).join(', ')}` : ''}`,
  );
  if (s.trailingComments > 0)
    lines.push(
      `statements that end after a trailing comment (counted, not a diff): ${s.trailingComments}`,
    );
  lines.push(s.diffs.length === 0 ? 'verdict: zero diff' : `verdict: ${s.diffs.length} diffs`);
  return lines;
}

async function indexed(root) {
  const { createEngine } = require(join(REPO, 'packages/engine/dist/index.js'));
  const engine = createEngine({
    version: '0.0.0-oracle',
    consumers: { inspect: false, store: 'memory', vscode: false },
  });
  const session = await engine.connect(
    { host: '127.0.0.1', port: 1, graph: 'ts-tier-oracle' },
    { readOnly: false },
  );
  try {
    await engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    return await engine.inspect(session, { root });
  } finally {
    await session.close();
  }
}

async function main(argv) {
  const args = argv.filter((a) => a !== '--javascript');
  const javascript = args.length < argv.length;
  const at = args.indexOf('--payload');
  const payloadPath = at === -1 ? undefined : args.splice(at, 2)[1];
  if (args.length !== 1 || (at !== -1 && payloadPath === undefined)) {
    process.stderr.write(
      'usage: node tools/ts-tier-oracle.mjs <workspace> [--javascript] [--payload <graph.json>]\n',
    );
    return 2;
  }
  const root = resolve(args[0]);
  try {
    const stat = statSync(root);
    if (!stat.isDirectory()) {
      process.stderr.write(`ts-tier-oracle: workspace root is not a directory: ${root}\n`);
      return 2;
    }
    readdirSync(root);
  } catch (caught) {
    const code =
      caught && typeof caught === 'object' && 'code' in caught && typeof caught.code === 'string'
        ? caught.code
        : caught instanceof Error
          ? caught.message
          : String(caught);
    if (code === 'ENOENT') {
      process.stderr.write(`ts-tier-oracle: workspace root does not exist: ${root}\n`);
    } else {
      process.stderr.write(`ts-tier-oracle: workspace root cannot be read: ${root} (${code})\n`);
    }
    return 2;
  }
  let payload;
  try {
    payload =
      payloadPath === undefined
        ? await indexed(root)
        : JSON.parse(readFileSync(payloadPath, 'utf8'));
  } catch (caught) {
    process.stderr.write(
      `ts-tier-oracle: ${caught instanceof Error ? caught.message : String(caught)} (run bun run build first)\n`,
    );
    return 2;
  }
  const s = compare(root, payload, { javascript });
  if (s.files === 0) {
    process.stderr.write(
      `ts-tier-oracle: no ${javascript ? 'JavaScript' : 'TS or TSX'} file examined under ${root}: nothing was compared\n`,
    );
    return 2;
  }
  process.stdout.write(`${summaryLines(root, s).join('\n')}\n`);
  return s.diffs.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
