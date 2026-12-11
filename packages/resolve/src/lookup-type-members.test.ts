// createDefinitionLookup.typeMembers (BMO-229 R1a, decisions 378, 379). Expected values come from
// lookup.ts's doc comment and contract.ts's DefinitionLookup.typeMembers, worked out by hand.
import type { ExtractedFile, TypeMember } from '@cpg/extract';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { extracted, seal } from '../test/files';
import type { DefinitionLookup, LookupDeclaredReturn, LookupTypeMember } from './contract';
import { createDefinitionLookup } from './lookup';

const STORE = '`src/a.ts`/Store#';
const SHARED = '`src/a.ts`/Shared#';
const REPO = '`src/b.ts`/Repo#';
const PLAIN = '`src/plain.ts`/Plain#';

function toLookup(spec: string): LookupTypeMember {
  const [name = '', kind = '', stat = '', fqn = '-'] = spec.trim().split(' ');
  const k: LookupTypeMember['kind'] = kind === 'property' || kind === 'accessor' ? kind : 'method';
  const base: LookupTypeMember = { name, kind: k, static: stat === 'true' };
  return fqn === '-' ? base : { ...base, fqn };
}

function parseMembers(raw: string): TypeMember[] {
  return raw
    .trim()
    .split('\n')
    .map((line) => {
      const [typeFqn = '', ...rest] = line.trim().split(' ');
      return { typeFqn, ...toLookup(rest.join(' ')) };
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

// Columns: typeFqn :: memberName :: comma-separated expected LookupTypeMembers
const QUERIES = `
${STORE} :: put :: put method false \`src/a.ts\`/Store#put().
${STORE} :: get :: get method false \`src/a.ts\`/Store#get()., get method false \`src/a.ts\`/Store#get().
${STORE} :: size :: size property false -
${REPO} :: find :: find method false \`src/b.ts\`/Repo#find().
${REPO} :: open :: open method true \`src/b.ts\`/Repo#open().
${REPO} :: run :: run accessor false \`src/b.ts\`/Repo#run().
${REPO} :: handler :: handler property false -
${SHARED} :: run :: run method false \`src/a.ts\`/Shared#run()., run accessor true -, run property false -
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

  it('returns { name, kind, static } plus fqn only when present, in (file path, channel) order', () => {
    const got = QUERIES.map(([t = '', n = '']) => membersOf(lookup, t, n));
    expect(got).toStrictEqual(QUERIES.map(([, , w = '']) => w.split(',').map(toLookup)));
    expect(membersOf(lookup, STORE, 'size').map((e) => Object.keys(e).toSorted())).toEqual([
      ['kind', 'name', 'static'],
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
    { fqn: FIND, returnBuiltin: 'ReadonlyArray' },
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
      [{ filePath: IN_B, returnBuiltin: 'ReadonlyArray' }],
    ]);
  });

  it('returns [] for an fqn no channel holds, a file without a channel, and a prefix of an fqn', () => {
    const misses = ['`src/missing.ts`/ghost().', PLAIN, '`src/a.ts`/make', '`src/a.ts`/'];
    expect(misses.map((fqn) => returnsOf(lookup, fqn))).toStrictEqual([[], [], [], []]);
  });
});
