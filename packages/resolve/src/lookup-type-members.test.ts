// createDefinitionLookup.typeMembers (BMO-229 R1a, decisions 378, 379). Expected values come from
// lookup.ts's doc comment and contract.ts's DefinitionLookup.typeMembers, worked out by hand.
import type { ExtractedFile, TypeMember } from '@cpg/extract';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { extracted, seal } from '../test/files';
import type {
  DefinitionLookup,
  LookupDeclaredReturn,
  LookupTypeBases,
  LookupTypeMember,
} from './contract';
import { createDefinitionLookup } from './lookup';

const STORE = '`src/a.ts`/Store#';
const SHARED = '`src/a.ts`/Shared#';
const REPO = '`src/b.ts`/Repo#';
const PLAIN = '`src/plain.ts`/Plain#';

/** `name kind static fqn` (fqn `-` when absent): the fields a channel entry and a lookup entry share. */
function memberFields(spec: string): Omit<LookupTypeMember, 'filePath'> {
  const [name = '', kind = '', stat = '', fqn = '-'] = spec.trim().split(' ');
  const k: LookupTypeMember['kind'] = kind === 'property' || kind === 'accessor' ? kind : 'method';
  const base = { name, kind: k, static: stat === 'true' };
  return fqn === '-' ? base : { ...base, fqn };
}

/** `name kind static fqn file`: an expected lookup entry; BMO-229 R1d adds the holding file. */
function toLookup(spec: string): LookupTypeMember {
  const [, , , , file = ''] = spec.trim().split(' ');
  return { ...memberFields(spec), filePath: wsPath(file) };
}

function parseMembers(raw: string): TypeMember[] {
  return raw
    .trim()
    .split('\n')
    .map((line) => {
      const [typeFqn = '', ...rest] = line.trim().split(' ');
      return { typeFqn, ...memberFields(rest.join(' ')) };
    });
}

function tsFile(path: string, sym: string, raw?: string): ExtractedFile {
  const base = {
    ...extracted(wsPath(path), { symbols: [`\`${path}\`/`, sym] }),
    grammarId: 'typescript',
  };
  return raw === undefined ? base : { ...base, typeMembers: parseMembers(raw) };
}

const fileA = tsFile(
  'src/a.ts',
  STORE,
  `
  ${STORE} put method false \`src/a.ts\`/Store#put().
  ${STORE} get method false \`src/a.ts\`/Store#get().
  ${STORE} get method false \`src/a.ts\`/Store#get().
  ${STORE} size property false -
  ${SHARED} run method false \`src/a.ts\`/Shared#run().
  ${SHARED} run accessor true -
`,
);
const fileB = tsFile(
  'src/b.ts',
  REPO,
  `
  ${REPO} find method false \`src/b.ts\`/Repo#find().
  ${REPO} open method true \`src/b.ts\`/Repo#open().
  ${REPO} run accessor false \`src/b.ts\`/Repo#run().
  ${REPO} handler property false -
  ${SHARED} run property false -
`,
);
// Reverse path order (b before a) verifies (file path, channel) order.
const SET = seal(fileB, fileA, tsFile('src/plain.ts', PLAIN));

// Columns: typeFqn :: memberName :: comma-separated expected LookupTypeMembers, each ending with the
// file whose channel holds it (BMO-229 R1d: Shared#'s property entry is src/b.ts's).
const QUERIES = `
${STORE} :: put :: put method false \`src/a.ts\`/Store#put(). src/a.ts
${STORE} :: get :: get method false \`src/a.ts\`/Store#get(). src/a.ts, get method false \`src/a.ts\`/Store#get(). src/a.ts
${STORE} :: size :: size property false - src/a.ts
${REPO} :: find :: find method false \`src/b.ts\`/Repo#find(). src/b.ts
${REPO} :: open :: open method true \`src/b.ts\`/Repo#open(). src/b.ts
${REPO} :: run :: run accessor false \`src/b.ts\`/Repo#run(). src/b.ts
${REPO} :: handler :: handler property false - src/b.ts
${SHARED} :: run :: run method false \`src/a.ts\`/Shared#run(). src/a.ts, run accessor true - src/a.ts, run property false - src/b.ts
`
  .trim()
  .split('\n')
  .map((l) => l.split(' :: ').map((c) => c.trim()));

function membersOf(l: DefinitionLookup, t: string, n: string): readonly LookupTypeMember[] {
  if (l.typeMembers === undefined) throw new Error('lookup has no typeMembers method');
  return l.typeMembers(t, n);
}

describe('createDefinitionLookup: typeMembers (BMO-229 R1a)', () => {
  const lookup = createDefinitionLookup(SET);

  it('returns { name, kind, static, filePath } plus fqn only when present, in (file path, channel) order', () => {
    const got = QUERIES.map(([t = '', n = '']) => membersOf(lookup, t, n));
    expect(got).toStrictEqual(QUERIES.map(([, , w = '']) => w.split(',').map(toLookup)));
    expect(membersOf(lookup, STORE, 'size').map((e) => Object.keys(e).toSorted())).toEqual([
      ['filePath', 'kind', 'name', 'static'],
    ]);
    expect(got.flat().some((e) => 'typeFqn' in e)).toBe(false);
  });

  it('returns [] for unknown type, unknown member, file without channel, and key-split collision', () => {
    const misses = [
      ['`src/missing.ts`/Ghost#', 'put'],
      [STORE, 'missing'],
      [STORE, 'find'],
      [PLAIN, 'go'],
      ['`src/a.ts`/Store#p', 'ut'],
    ] as const;
    expect(misses.map(([t, n]) => membersOf(lookup, t, n))).toStrictEqual([[], [], [], [], []]);
  });
});

// BMO-229 R1c (decision 411): createDefinitionLookup.declaredReturns. Expected values from lookup.ts's
// doc comment and contract.ts's DefinitionLookup.declaredReturns, by hand. SHARED_FN sits in both
// channels, and the files are sealed b before a, so (file path, channel) order is pinned.
const MAKE = '`src/a.ts`/make().';
const BARE = '`src/a.ts`/bare().';
const SHARED_FN = '`src/a.ts`/shared().';
const FIND = '`src/b.ts`/Repo#find().';
const RETURNS_A: ExtractedFile = {
  ...tsFile('src/a.ts', MAKE),
  returnTypes: [
    { fqn: MAKE, returnType: 'Store' },
    { fqn: SHARED_FN, returnBuiltin: 'String' },
    { fqn: MAKE, returnType: 'Other' },
    { fqn: BARE },
  ],
};
const RETURNS_B: ExtractedFile = {
  ...tsFile('src/b.ts', FIND),
  returnTypes: [
    { fqn: SHARED_FN, returnType: 'Repo' },
    { fqn: FIND, returnBuiltin: 'ReadonlyArray', returnTypeArgs: [{ type: 'Repo' }, {}] },
  ],
};
const RETURN_SET = seal(RETURNS_B, RETURNS_A, tsFile('src/plain.ts', PLAIN));
const IN_A = wsPath('src/a.ts');
const IN_B = wsPath('src/b.ts');

function returnsOf(l: DefinitionLookup, fqn: string): readonly LookupDeclaredReturn[] {
  if (l.declaredReturns === undefined) throw new Error('lookup has no declaredReturns method');
  return l.declaredReturns(fqn);
}

describe('createDefinitionLookup: declaredReturns (BMO-229 R1c)', () => {
  const lookup = createDefinitionLookup(RETURN_SET);

  it('returns { filePath } plus returnType and returnBuiltin only when present, in (file path, channel) order', () => {
    expect([MAKE, BARE, SHARED_FN, FIND].map((fqn) => returnsOf(lookup, fqn))).toStrictEqual([
      [
        { filePath: IN_A, returnType: 'Store' },
        { filePath: IN_A, returnType: 'Other' },
      ],
      [{ filePath: IN_A }],
      [
        { filePath: IN_A, returnBuiltin: 'String' },
        { filePath: IN_B, returnType: 'Repo' },
      ],
      // Decision 533: returnTypeArgs is copied as the channel holds it.
      [{ filePath: IN_B, returnBuiltin: 'ReadonlyArray', returnTypeArgs: [{ type: 'Repo' }, {}] }],
    ]);
  });

  it('returns [] for an fqn no channel holds, a file without a channel, and a prefix of an fqn', () => {
    const misses = ['`src/missing.ts`/ghost().', PLAIN, '`src/a.ts`/make', '`src/a.ts`/'];
    expect(misses.map((fqn) => returnsOf(lookup, fqn))).toStrictEqual([[], [], [], []]);
  });
});

// BMO-229 R1d (decisions 394, 414): each typeMembers entry carries the file whose channel holds it
// and copies C-EXTRACT TypeMember's type, typeBuiltin, elementType, elementBuiltin and nullable when
// the channel entry has them; an absent field stays an absent key. Expected values from contract.ts's
// LookupTypeMember, by hand. src/u.ts holds an entry under src/t.ts's Opts#, so filePath is the
// holding file, not the type's.
const OPTS = '`src/t.ts`/Opts#';
const FIELDS_T: ExtractedFile = {
  ...tsFile('src/t.ts', OPTS),
  typeMembers: [
    { typeFqn: OPTS, name: 's', kind: 'property', static: false, fqn: `${OPTS}s.`, type: 'Store' },
    { typeFqn: OPTS, name: 'o', kind: 'property', static: false, type: 'Store', nullable: true },
    {
      typeFqn: OPTS,
      name: 'items',
      kind: 'property',
      static: true,
      typeBuiltin: 'ReadonlyArray',
      elementType: 'Store',
    },
    {
      typeFqn: OPTS,
      name: 'names',
      kind: 'property',
      static: false,
      typeBuiltin: 'Array',
      elementBuiltin: 'String',
    },
    { typeFqn: OPTS, name: 'meta', kind: 'property', static: false },
    // BMO-174: a name the type's own code writes, which no declaration makes.
    { typeFqn: OPTS, name: 'run', kind: 'property', static: false, overwritten: true },
    // BMO-263 (decision 516): one whose writes store a function, before any code of the object runs.
    {
      typeFqn: OPTS,
      name: 'stop',
      kind: 'property',
      static: false,
      overwritten: true,
      fqn: '`src/t.ts`/Opts#stop().',
      certain: true,
      settled: true,
    },
    // BMO-270 (decision 524): `isOpen(): this is Opts`.
    { typeFqn: OPTS, name: 'isOpen', kind: 'method', static: false, thisGuard: true },
    // BMO-272 (decision 528): `copy(o, { held: api.on })`.
    {
      typeFqn: OPTS,
      name: 'held',
      kind: 'property',
      static: true,
      overwritten: true,
      type: 'api',
      path: ['on'],
      named: true,
      by: 'copy',
    },
    // Loop 13 (decision 560): `copy(o, require('./w'))`.
    {
      typeFqn: OPTS,
      name: '*',
      kind: 'property',
      static: true,
      overwritten: true,
      by: 'copy',
      module: './w',
    },
    // BMO-273 (decision 532): `this.f = this` in a JavaScript class: some `this` of it.
    {
      typeFqn: OPTS,
      name: 'self',
      kind: 'property',
      static: false,
      overwritten: true,
      type: OPTS,
      open: true,
    },
  ],
};
const FIELDS_U: ExtractedFile = {
  ...tsFile('src/u.ts', '`src/u.ts`/Other#'),
  typeMembers: [{ typeFqn: OPTS, name: 's', kind: 'property', static: false, type: 'Other' }],
};
const IN_T = wsPath('src/t.ts');
const IN_U = wsPath('src/u.ts');

describe('createDefinitionLookup: typeMembers carries filePath and the type fields (BMO-229 R1d)', () => {
  const lookup = createDefinitionLookup(seal(FIELDS_U, FIELDS_T));

  it('copies certain and settled beside overwritten when present (BMO-263)', () => {
    expect(membersOf(lookup, OPTS, 'stop')).toStrictEqual([
      {
        name: 'stop',
        kind: 'property',
        static: false,
        fqn: '`src/t.ts`/Opts#stop().',
        filePath: IN_T,
        overwritten: true,
        certain: true,
        settled: true,
      },
    ]);
  });

  it('copies thisGuard when present (BMO-270)', () => {
    expect(membersOf(lookup, OPTS, 'isOpen')).toStrictEqual([
      { name: 'isOpen', kind: 'method', static: false, filePath: IN_T, thisGuard: true },
    ]);
  });

  it('copies path, named and by when present (BMO-272)', () => {
    expect(membersOf(lookup, OPTS, 'held')).toStrictEqual([
      {
        name: 'held',
        kind: 'property',
        static: true,
        filePath: IN_T,
        overwritten: true,
        type: 'api',
        path: ['on'],
        named: true,
        by: 'copy',
      },
    ]);
  });

  it('copies module when present (loop 13, decision 560)', () => {
    expect(membersOf(lookup, OPTS, '*')).toStrictEqual([
      {
        name: '*',
        kind: 'property',
        static: true,
        filePath: IN_T,
        overwritten: true,
        by: 'copy',
        module: './w',
      },
    ]);
  });

  it('copies open when present (BMO-273)', () => {
    expect(membersOf(lookup, OPTS, 'self')).toStrictEqual([
      {
        name: 'self',
        kind: 'property',
        static: false,
        filePath: IN_T,
        overwritten: true,
        type: OPTS,
        open: true,
      },
    ]);
  });

  it('copies overwritten when present (BMO-174)', () => {
    expect(membersOf(lookup, OPTS, 'run')).toStrictEqual([
      { name: 'run', kind: 'property', static: false, filePath: IN_T, overwritten: true },
    ]);
  });

  it('copies type, typeBuiltin, elementType, elementBuiltin and nullable when present, and nothing else', () => {
    expect(
      ['s', 'o', 'items', 'names', 'meta'].map((n) => membersOf(lookup, OPTS, n)),
    ).toStrictEqual([
      [
        {
          name: 's',
          kind: 'property',
          static: false,
          fqn: `${OPTS}s.`,
          filePath: IN_T,
          type: 'Store',
        },
        { name: 's', kind: 'property', static: false, filePath: IN_U, type: 'Other' },
      ],
      [
        {
          name: 'o',
          kind: 'property',
          static: false,
          filePath: IN_T,
          type: 'Store',
          nullable: true,
        },
      ],
      [
        {
          name: 'items',
          kind: 'property',
          static: true,
          filePath: IN_T,
          typeBuiltin: 'ReadonlyArray',
          elementType: 'Store',
        },
      ],
      [
        {
          name: 'names',
          kind: 'property',
          static: false,
          filePath: IN_T,
          typeBuiltin: 'Array',
          elementBuiltin: 'String',
        },
      ],
      [{ name: 'meta', kind: 'property', static: false, filePath: IN_T }],
    ]);
  });
});

// BMO-229 R1f (controller decision 419): createDefinitionLookup.typeBases. Expected values from
// contract.ts's DefinitionLookup.typeBases and LookupTypeBases, by hand: every file's typeBases entry
// for the fqn, in (file path, channel) order, each { filePath, bases, complete } without typeFqn.
// src/b.ts is sealed first, and src/a.ts holds two merged declarations of Sub#, so both orders show.
const SUB = '`src/a.ts`/Sub#';
const LIST = '`src/a.ts`/List#';
const BASES_A: ExtractedFile = {
  ...tsFile('src/a.ts', SUB),
  typeBases: [
    { typeFqn: SUB, bases: ['Base'], complete: true },
    { typeFqn: LIST, bases: [], complete: false },
    { typeFqn: SUB, bases: ['J', 'K'], complete: true },
  ],
};
const BASES_B: ExtractedFile = {
  ...tsFile('src/b.ts', REPO),
  typeBases: [{ typeFqn: SUB, bases: ['Extra'], complete: true }],
};
const BASES_SET = seal(BASES_B, BASES_A, tsFile('src/plain.ts', PLAIN));

function basesOf(l: DefinitionLookup, typeFqn: string): readonly LookupTypeBases[] {
  if (l.typeBases === undefined) throw new Error('lookup has no typeBases method');
  return l.typeBases(typeFqn);
}

describe('createDefinitionLookup: typeBases (BMO-229 R1f)', () => {
  const lookup = createDefinitionLookup(BASES_SET);

  it('returns each entry as { filePath, bases, complete }, in (file path, channel) order', () => {
    expect([SUB, LIST].map((t) => basesOf(lookup, t))).toStrictEqual([
      [
        { filePath: wsPath('src/a.ts'), bases: ['Base'], complete: true },
        { filePath: wsPath('src/a.ts'), bases: ['J', 'K'], complete: true },
        { filePath: wsPath('src/b.ts'), bases: ['Extra'], complete: true },
      ],
      [{ filePath: wsPath('src/a.ts'), bases: [], complete: false }],
    ]);
  });

  it('returns [] for a type no channel holds, a file without a channel, and a prefix of an fqn', () => {
    const misses = ['`src/missing.ts`/Ghost#', PLAIN, '`src/a.ts`/Sub', REPO];
    expect(misses.map((t) => basesOf(lookup, t))).toStrictEqual([[], [], [], []]);
  });
});
