// What ty is shown of code it misjudges though the source settles it (loop 15, sprint 15C2-1): the same text
// with the misjudged thing written another way. No token moves: what is written differently is as long as it
// was, and what is added stands at the end of a line or after the last one.
import type { WorkspacePath } from '@cpg/model';
import type { LookupPythonClass, LookupPythonMember, RefSite } from './contract';
import type { PythonFile, PythonFiles } from './python-scripts';
import { keyOf, startsOf, withoutBases, type BaseAnswer, type Cut } from './ty-bases';
import { UNBOUND } from './ty-search';
import {
  annotationIn,
  blanked,
  codeOf,
  edited,
  isBinding,
  isBoundAgain,
  isIn,
  libraryName,
  NAME,
  partsOf,
  pastBracket,
  put,
  sourceOf,
  type Edit,
  type Head,
  type Source,
  type Span,
} from './ty-source';

/** What the rules read beside one file's text. */
export interface TextFacts extends Names {
  /** What ty says of the base with this site (`basesToCut`). */
  readonly answerOf: (filePath: WorkspacePath, site: string) => BaseAnswer | undefined;
  /** Whether ty knows nothing of what the import with this site binds. */
  readonly isUnknown: (filePath: WorkspacePath, site: string) => boolean;
}

/** Names that hold for every file, whatever file says them. */
export interface Names {
  /** What a type variable is bound to, by its last name. */
  readonly bounds: ReadonlySet<string>;
  /** The attributes given a value, or deleted, through another name than `self`. */
  readonly written: ReadonlySet<string>;
}

/** The two texts of a file. */
export interface Texts {
  /** What ty itself is shown. */
  readonly first: (filePath: WorkspacePath, text: string) => string;
  /** What the second look is shown, without the bases of `cuts` too. */
  readonly second: (filePath: WorkspacePath, text: string, cuts?: readonly Cut[]) => string;
}

const TYPING: ReadonlySet<string> = new Set(['typing', 'typing_extensions']);
const FUNCTOOLS: ReadonlySet<string> = new Set(['functools']);

/** The classes of the workspace, and what the objects of each may hold. */
interface Classes {
  /** Whether an object of the class, or of one below it, may be given the attribute `name`. */
  readonly isWritten: (entry: LookupPythonClass, name: string) => boolean;
  /** Whether what the class inherits as `name` is a property with a setter. */
  readonly hasSetter: (entry: LookupPythonClass, name: string) => boolean;
}

type Graph = ReadonlyMap<LookupPythonClass, readonly LookupPythonClass[]>;

/** `from`, and all that `graph` leads to from there. */
function reached(from: Iterable<LookupPythonClass>, graph: Graph): ReadonlySet<LookupPythonClass> {
  const all = new Set(from);
  for (const one of all) for (const next of graph.get(one) ?? []) all.add(next);
  return all;
}

const isSetter = (members: readonly LookupPythonMember[], name: string): boolean =>
  members.every(({ kind }) => kind === 'def') &&
  members.some(({ decorators = [] }) =>
    decorators.some(({ parts }) => parts?.at(-1) === 'setter' && parts.at(-2) === name),
  );

function classesOf(files: PythonFiles, { answerOf }: TextFacts): Classes {
  const found = [...files].flatMap(([filePath, { pythonClasses }]) =>
    (pythonClasses?.classes ?? []).map((entry) => ({ entry, filePath })),
  );
  const at = new Map(
    found.map(({ entry, filePath }) => [keyOf(filePath, entry.position), entry] as const),
  );
  const up = new Map<LookupPythonClass, readonly LookupPythonClass[]>();
  const down = new Map<LookupPythonClass, LookupPythonClass[]>();
  for (const { entry, filePath } of found) {
    const above = entry.bases.flatMap(({ site }) =>
      (site === undefined ? [] : (answerOf(filePath, site)?.places ?? [])).flatMap(
        (place) => (place && at.get(keyOf(place.filePath, place.position))) ?? [],
      ),
    );
    up.set(entry, above);
    for (const base of above) down.set(base, [...(down.get(base) ?? []), entry]);
  }
  return {
    isWritten: (entry, name) =>
      [...reached(reached([entry], down), up)].some(
        ({ dynamicWrites, writes }) => dynamicWrites === true || writes.includes(name),
      ),
    // The first class on each way up that binds the name is the one that counts.
    hasSetter: (entry, name) => {
      const all = new Set(up.get(entry));
      let isFound = false;
      for (const one of all) {
        const members = one.members.filter((member) => member.name === name);
        if (members.length === 0) for (const next of up.get(one) ?? []) all.add(next);
        else if (isSetter(members, name)) isFound = true;
        else return false;
      }
      return isFound;
    },
  };
}

/**
 * A decorator of functools over a def that does not say what it returns. ty takes what it gives for unknown.
 * `cached_property` is a `property` to every reader, unless the object may hold something else under the name.
 * What a cache is over gives what it gave without; only the wrapper's own members (`f.cache_clear`) are lost,
 * so the second look has it as written.
 */
function cached(source: Source, classes: Classes, names: Names, isSecond: boolean): Edit[] {
  return source.lines.flatMap(({ head }) => {
    if (head === undefined || head.isClass || head.returns !== undefined) return [];
    return head.decorators.flatMap(({ last, parts, span: [from, to] }, i) => {
      const name = libraryName(source, parts, FUNCTOOLS, head);
      if (name === 'cache' || name === 'lru_cache') {
        if (isSecond) return [];
        return [i === 0 ? put([from, from + 1], '+') : blanked(source.text, [from, to])];
      }
      const entry = head.owner?.entry;
      if (name !== 'cached_property' || entry === undefined) return [];
      const isOther =
        classes.isWritten(entry, head.name) ||
        source.imports.has('property') ||
        isBoundAgain(source, 'property', head) ||
        names.written.has(head.name);
      return isOther ? [] : [put([from + 1, last], ''), put([last, to], 'property')];
    });
  });
}

const OF_CLASS = String.raw`(?:(?<![\p{ID_Continue}.])(?:type[ \t]*\((?:[^()]|\([^()]*\))*\)|cls)|\.__class__)`;
const COMPARED = String.raw`(?:==|!=|is[ \t]+not\b|is\b)`;
const COMPARISONS = [
  String.raw`(?<=${OF_CLASS}\.(?<m>${NAME})(?:\.__func__)?[ \t]*)${COMPARED}(?=[ \t]*[\p{ID_Continue}.]+\.\k<m>(?![\p{ID_Continue}]|[ \t]*[.([]))`,
  String.raw`(?<=\.(?<m>${NAME})(?:\.__func__)?[ \t]*)${COMPARED}(?=[ \t]*[\p{ID_Continue}.]*${OF_CLASS}\.\k<m>(?![\p{ID_Continue}]|[ \t]*[([]))`,
  String.raw`(?<=\.__func__[ \t]*)${COMPARED}`,
].map((source) => new RegExp(source, 'gu'));
const HAS = /(?<![\p{ID_Continue}.]|def[ \t]+)hasattr(?=[ \t]*\([ \t]*(?:self|cls)[ \t]*,)/gu;

const matches = (code: string, pattern: RegExp, text: string): Edit[] =>
  [...code.matchAll(pattern)].map(({ 0: all, index }) => put([index, index + all.length], text));

/**
 * What ty takes for always false and drops the code after: a method that a class gives compared with one of
 * the same name, and `hasattr` of the object itself. ty knows neither `@` of two functions nor the name.
 */
const compared = ({ code }: Source): Edit[] => [
  ...(/\.__(?:class|func)__|\bcls\.|\btype[ \t]*\(/.test(code)
    ? COMPARISONS.flatMap((pattern) => matches(code, pattern, '@'))
    : []),
  ...matches(code, HAS, UNBOUND),
];

/**
 * `x: T = None`, then `x is None`: ty holds it for always false, and drops the code there and what that gives.
 */
const defaulted = ({ code, lines, text }: Source): Edit[] =>
  lines.flatMap(({ head }, i) => {
    if (head === undefined || head.isClass) return [];
    const names = partsOf(code, head.inside).flatMap((part) => {
      const { name, type, value } = annotationIn(code, part) ?? {};
      if (type === undefined || value !== 'None') return [];
      return /\b(?:None|Optional|Any|object)\b/.test(text.slice(...type)) ? [] : [name];
    });
    if (names.length === 0) return [];
    const tested = new RegExp(
      String.raw`(?<=(?<![\p{ID_Continue}.])(?:${names.join('|')})[ \t]+)is(?:[ \t]+not)?(?=[ \t]+None\b)`,
      'gu',
    );
    const from = (head.returns ?? head.inside)[1];
    const after = lines.slice(i + 1).find(({ owner }) => !isIn(owner, head));
    const body = code.slice(from, after?.span[0] ?? code.length);
    return matches(body, tested, '@').map((edit) => ({
      ...edit,
      from: from + edit.from,
      to: from + edit.to,
    }));
  });

/** The imports of a file that give a parameter of `Generic[..]` or `Protocol[..]`, from outside `typing`. */
function parametersOf({ code, imports, lines }: Source): readonly RefSite[] {
  const names = lines.flatMap(({ head }) => {
    if (head?.isClass !== true) return [];
    const [start, end] = head.inside;
    const generic = /(?<![\p{ID_Continue}])(?:Generic|Protocol)[ \t]*(?=\[)/gu;
    return [...code.slice(start, end).matchAll(generic)].flatMap(({ 0: all, index }) => {
      const open = start + index + all.length;
      const inside: Span = [open + 1, pastBracket(code, open) - 1];
      return partsOf(code, inside).map((part) => code.slice(...part).trim());
    });
  });
  return [...new Set(names)].flatMap((name) =>
    (imports.get(name) ?? []).filter(
      ({ importBinding: binding }) =>
        binding?.imported !== undefined && !TYPING.has(binding.module),
    ),
  );
}

/** `T`, or `A as T`, of an import. */
const IMPORTED = /^[\p{ID_Continue}]+(?:\s+as\s+[\p{ID_Continue}]+)?/u;
const TAKES_PARAMETERS = /\b(?:Generic|Protocol)[ \t]*\[/;

/** The imports of `file` that give a parameter of `Generic[..]` or `Protocol[..]`, from outside `typing`. */
export const parameterImports = (file: PythonFile, text: string): readonly RefSite[] =>
  TAKES_PARAMETERS.test(text) ? parametersOf(sourceOf(text, file)) : [];

/**
 * A type variable of its own for each name that ty does not know and that a class takes for a parameter. The
 * import binds another name: an annotation that is read late would have both values.
 */
function parameters(source: Source, isUnknown: (site: string) => boolean): Edit[] {
  const { code, lines, text } = source;
  if (!TAKES_PARAMETERS.test(text)) return [];
  const starts = startsOf(text);
  return parametersOf(source).flatMap(({ id, importBinding, position }) => {
    const at = (starts[position.row] ?? text.length) + position.column;
    const span = lines.find(({ span: [from, to] }) => from <= at && at <= to)?.span;
    const { local = '' } = importBinding ?? {};
    const named = IMPORTED.exec(code.slice(at))?.[0] ?? '';
    if (span === undefined || local === '' || !named.endsWith(local) || !isUnknown(id)) return [];
    const variable = UNBOUND + local;
    const past = at + named.length;
    const end = span[0] + code.slice(...span).trimEnd().length;
    return [
      put([past - local.length, past], UNBOUND),
      put(
        [end, end],
        `;from typing import TypeVar as ${variable};${local}=${variable}("${local}")`,
      ),
    ];
  });
}

/** Whether the first parameter of the method is no object of its class. */
const isOfClass = ({ decorators, name }: Head): boolean =>
  /^__(?:new|init_subclass|class_getitem)__$/.test(name) ||
  decorators.some(({ parts }) => /^(?:class|static)method$/.test(parts.at(-1) ?? ''));

/** `self.N = v` for a property N that is inherited with its setter: ty takes N for a field of the class. */
function assigned({ code, lines }: Source, { hasSetter }: Classes): Edit[] {
  const targets = new Map<Head, RegExp | undefined>();
  /** `self.N =` at the start of a statement of the method `def`. */
  const targetOf = (def: Head): RegExp | undefined => {
    const entry = def.owner?.entry;
    const [self] = new RegExp(NAME, 'u').exec(code.slice(...def.inside)) ?? [];
    if (entry === undefined || self === undefined || isOfClass(def)) return undefined;
    const names = entry.writes.filter(
      (name) => !entry.members.some((member) => member.name === name) && hasSetter(entry, name),
    );
    if (names.length === 0) return undefined;
    return new RegExp(
      String.raw`(?<=^(?:.*[;:])?[ \t]*${self}[ \t]*\.[ \t]*(?:${names.join('|')})[ \t]*)=(?!=)`,
      'gmu',
    );
  };
  return lines.flatMap(({ span, owner, head }) => {
    let def = head ?? owner;
    while (def?.owner?.isClass === false) def = def.owner;
    if (def === undefined || def.isClass) return [];
    if (!targets.has(def)) targets.set(def, targetOf(def));
    const target = targets.get(def);
    if (target === undefined) return [];
    return [...code.slice(...span).matchAll(target)].map(({ index }) =>
      put([span[0] + index, span[0] + index + 1], ';'),
    );
  });
}

/** `@final` of a generic class: ty then finds no member on one whose parameters are not given. */
const finals = (source: Source): Edit[] =>
  source.lines.flatMap(({ head }) =>
    head?.isClass === true && head.isGeneric
      ? head.decorators
          .filter(({ parts }) => libraryName(source, parts, TYPING, head) === 'final')
          .map(({ span }) => blanked(source.text, span))
      : [],
  );

/** The `Protocol` base of each class that a type variable is bound to: ty names no member through one. */
const protocols = (source: Source, { bounds }: Names): readonly Cut[] =>
  (source.file.pythonClasses?.classes ?? []).flatMap(({ bases, name, position }) => {
    if (!bounds.has(name)) return [];
    const i = bases.findIndex(
      ({ parts = [], subscript }) =>
        !subscript && libraryName(source, parts, TYPING) === 'Protocol',
    );
    return i === -1 ? [] : [{ position, bases: new Set([i]) }];
  });

/**
 * Whether the class `owner` binds `name` by a def or an annotated field each time: neither is a type. A class,
 * an import or a plain assignment may be one, and then it is what the annotation means.
 */
function isNoType({ code, lines }: Source, owner: Head, name: string): boolean {
  const bound = owner.entry?.members.filter((member) => member.name === name) ?? [];
  if (bound.length === 0) return false;
  const known = lines.filter(({ span, owner: in_, head }) => {
    if (in_ !== owner) return false;
    if (head !== undefined) return !head.isClass && head.name === name;
    const field = annotationIn(code, span);
    return field?.name === name && !/\bTypeAlias\b/.test(code.slice(...field.type));
  });
  return known.length === bound.length;
}

/** The statement that binds `other` to what the module binds `name` to; undefined when that is not one thing. */
function sameAs({ code, imports, lines }: Source, name: string, other: string): string | undefined {
  const statements = new Set(
    (imports.get(name) ?? []).flatMap(({ aliased, importBinding: binding, scope }) => {
      if (binding === undefined || scope !== '$root') return [];
      const { imported, module, relativeDepth } = binding;
      if (imported !== undefined)
        return [`from ${'.'.repeat(relativeDepth)}${module} import ${imported} as ${other}`];
      return [aliased === true ? `import ${module} as ${other}` : `${other}=${name}`];
    }),
  );
  for (const { span, owner, head } of lines) {
    if (owner !== undefined) continue;
    if (head?.name === name) statements.add(head.isClass ? `${other}=${name}` : '');
    else if (isBinding(code.slice(...span), name)) statements.add('');
  }
  const [only = ''] = statements;
  return statements.size === 1 && only !== '' ? only : undefined;
}

/**
 * A name in an annotation that a member of the class has too. An annotation that is not evaluated is read in
 * the module (PEP 563, `typing.get_type_hints`), and ty reads it in the class. It is given another name of
 * its length, which the module binds to the same thing after its last line.
 */
function annotated(source: Source): { readonly edits: Edit[]; readonly added: string } {
  const { code, file, lines, text } = source;
  const isLate = file.refSites.some(
    ({ importBinding }) =>
      importBinding?.module === '__future__' && importBinding.imported === 'annotations',
  );
  const others = new Map<string, readonly [other: string, statement: string] | undefined>();
  let next = 0x4e00;
  const otherOf = (name: string): string | undefined => {
    if (!others.has(name)) {
      while (text.includes(String.fromCodePoint(next))) next += 1;
      const other = String.fromCodePoint(next) + name.slice(1);
      const statement = sameAs(source, name, other);
      others.set(name, statement === undefined ? undefined : [other, statement]);
      next += 1;
    }
    return others.get(name)?.[0];
  };
  const edits = lines.flatMap(({ span, owner, head }) => {
    if (owner?.entry === undefined || head?.isClass === true) return [];
    const { members } = owner.entry;
    const types = (head === undefined ? [span] : partsOf(code, head.inside)).flatMap((part) => {
      const type = annotationIn(code, part)?.type;
      return type === undefined ? [] : [type];
    });
    if (head?.returns !== undefined) types.push(head.returns);
    return types.flatMap(([start, end]) => {
      if (/\bLiteral\b/.test(code.slice(start, end))) return [];
      const words = text
        .slice(start, end)
        .matchAll(/(?<![\p{ID_Continue}.])[\p{ID_Start}_]\p{ID_Continue}*/gu);
      return [...words].flatMap(({ 0: name, index }) => {
        const at = start + index;
        const isRead = code.charAt(at) === '"' || (isLate && code.startsWith(name, at));
        if (!isRead || !members.some((member) => member.name === name)) return [];
        const other = isNoType(source, owner, name) ? otherOf(name) : undefined;
        return other === undefined ? [] : [put([at, at + name.length], other)];
      });
    });
  });
  const added = [...others.values()].map((other) => (other === undefined ? '' : `\n${other[1]}`));
  return { edits, added: added.join('') };
}

const BOUND =
  /(?<![\p{ID_Continue}])bound\s*=\s*["']?(?:[\p{ID_Continue}]+\.)*([\p{ID_Continue}]+)/gu;
/** A def or class with type parameters. */
const GENERIC = /^[ \t]*(?:(?:async[ \t]+)?def|class)[ \t]+[\p{ID_Continue}]+[ \t]*(?=\[)/gmu;
const PARAMETER = new RegExp(String.raw`^\s*${NAME}\s*:\s*(?:${NAME}\.)*(${NAME})\s*$`, 'u');

function boundsIn(text: string): ReadonlySet<string> {
  const bounds = new Set<string>();
  if (!/\bbound\s*=/.test(text) && text.search(GENERIC) === -1) return bounds;
  const code = codeOf(text);
  const insideOf = ({ 0: all, index = 0 }: RegExpMatchArray): Span => {
    const open = index + all.length;
    return [open + 1, pastBracket(code, open) - 1];
  };
  for (const variable of code.matchAll(/TypeVar[ \t]*(?=\()/g))
    for (const [, name = ''] of text.slice(...insideOf(variable)).matchAll(BOUND)) bounds.add(name);
  for (const generic of code.matchAll(GENERIC)) {
    for (const part of partsOf(code, insideOf(generic))) {
      const name = PARAMETER.exec(code.slice(...part))?.[1];
      if (name !== undefined) bounds.add(name);
    }
  }
  return bounds;
}

/** What gives an attribute a value: `x.N = v`, `x.N += v`; and, of the targets `del a, x.N` or `a, x.N = v`, one. */
const GIVEN = new RegExp(String.raw`\.(${NAME})[ \t]*(?:[-+*/%&|^@]|//|\*\*|<<|>>)?=(?!=)`, 'gu');
const LISTED = /^[ \t]*del[ \t]+(.*)$|^([^()[\]{}=]*,[^()[\]{}=]*)=(?!=)/u;
const TARGET = new RegExp(String.raw`\.(${NAME})[ \t]*$`, 'u');
const GIVEN_BY_NAME =
  /(?:setattr(?:__)?\(\s*(?!self\s*,)[^,()]*,\s*|(?<!(?<![\p{ID_Continue}.])self)\.__dict__\[\s*)["']([\p{ID_Continue}]+)["']/gu;

function writtenIn(text: string): ReadonlySet<string> {
  const written = new Set([...text.matchAll(GIVEN_BY_NAME)].map(([, name = '']) => name));
  const give = (code: string, match: RegExpExecArray | null): void => {
    const [, name = ''] = match ?? [];
    const isOwn = /(?<![\p{ID_Continue}.])self$/u.test(code.slice(0, match?.index));
    if (name !== '' && !isOwn) written.add(name);
  };
  for (const statement of codeOf(text).split(/[\n;]/)) {
    if (!statement.includes('.')) continue;
    for (const match of statement.matchAll(GIVEN)) give(statement, match);
    const [, deleted, listed] = LISTED.exec(statement) ?? [];
    for (const target of (deleted ?? listed ?? '').split(',')) give(target, TARGET.exec(target));
  }
  return written;
}

/** The names of `Names` that a text says. */
export const namesIn = (text: string): Names => ({
  bounds: boundsIn(text),
  get written() {
    return writtenIn(text);
  },
});

/** What `read` gives of a file; `instead` when it throws, and for that file from then on. */
export type PerFile = <T>(filePath: WorkspacePath, read: () => T, instead: T) => T;

/** `onThrow` hears of each file once. */
export function perFileOf(onThrow: (filePath: WorkspacePath, error: unknown) => void): PerFile {
  const failed = new Set<WorkspacePath>();
  return (filePath, read, instead) => {
    if (failed.has(filePath)) return instead;
    try {
      return read();
    } catch (error) {
      failed.add(filePath);
      onThrow(filePath, error);
      return instead;
    }
  };
}

const NAMES_BEHIND_DOTS = new RegExp(String.raw`(?<=\.[ \t]*)${NAME}`, 'gu');

/**
 * The names that the files say. Of a file that cannot be read, each name behind a dot may be given a value.
 * What is written is looked for when it is first asked.
 */
export function namesOf(files: ReadonlyMap<WorkspacePath, string>, perFile: PerFile): Names {
  const all = [...files].map(([filePath, text]) => ({
    filePath,
    text,
    names: perFile(filePath, () => namesIn(text), undefined),
  }));
  let written: ReadonlySet<string> | undefined;
  return {
    bounds: new Set(all.flatMap(({ names }) => [...(names?.bounds ?? [])])),
    get written() {
      return (written ??= new Set(
        all.flatMap(({ filePath, names, text }) => [
          ...(perFile(filePath, () => names?.written, undefined) ??
            text.match(NAMES_BEHIND_DOTS) ??
            []),
        ]),
      ));
    },
  };
}

/** ty does not look beside a script with a metadata block (PEP 723), where Python looks first. */
const SCRIPT = /^# \/\/\/ script(?=[ \t\r]*$)/gm;

export function textsOf(files: PythonFiles, facts: TextFacts): Texts {
  const classes = classesOf(files, facts);
  let last: { readonly filePath: WorkspacePath; readonly source: Source } | undefined;
  const read = (filePath: WorkspacePath, text: string): Source => {
    if (last?.filePath !== filePath || last.source.text !== text)
      last = { filePath, source: sourceOf(text, files.get(filePath) ?? { refSites: [] }) };
    return last.source;
  };
  /** `source` with the edits of both looks and `more`, without the bases of `cuts`. */
  const shown = (source: Source, more: readonly Edit[], cuts: readonly Cut[] = []): string => {
    const { added, edits } = annotated(source);
    const all = [
      ...edits,
      ...more,
      ...compared(source),
      ...defaulted(source),
      ...assigned(source, classes),
      ...matches(source.text, SCRIPT, '# ///'),
    ];
    return withoutBases(edited(source.text, all), cuts) + added;
  };
  return {
    first: (filePath, text) => {
      const source = read(filePath, text);
      return shown(source, cached(source, classes, facts, false));
    },
    second: (filePath, text, cuts = []) => {
      const source = read(filePath, text);
      const own = [
        ...cached(source, classes, facts, true),
        ...finals(source),
        ...parameters(source, (site) => facts.isUnknown(filePath, site)),
      ];
      return shown(source, own, [...cuts, ...protocols(source, facts)]);
    },
  };
}

/** `texts`, with a file that a rule throws on as it is written. */
export const safely = (texts: Texts, perFile: PerFile): Texts => ({
  first: (filePath, text) => perFile(filePath, () => texts.first(filePath, text), text),
  second: (filePath, text, cuts) =>
    perFile(filePath, () => texts.second(filePath, text, cuts), text),
});
