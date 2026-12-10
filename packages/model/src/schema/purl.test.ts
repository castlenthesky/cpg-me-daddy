// makePackagePurl: a PACKAGE's key (schema version 15). Expected values come from the Package URL
// specification (github.com/package-url/purl-spec: `pkg:<type>/<namespace>/<name>`, each segment
// percent-encoded; npm: a scope is the namespace and its `@` is encoded, names lowercased; pypi:
// names lowercased with `_` read as `-`) and PEP 503's name normalization (runs of `-`, `_` and `.`
// are one `-`), never from running the code.
import { describe, expect, it } from 'vitest';
import { makePackagePurl } from '../index';

describe('makePackagePurl: npm', () => {
  it.each([
    ['@cpg/engine', 'pkg:npm/%40cpg/engine'],
    ['yaml', 'pkg:npm/yaml'],
    ['@modelcontextprotocol/server', 'pkg:npm/%40modelcontextprotocol/server'],
    ['JSONStream', 'pkg:npm/jsonstream'],
    ['lodash.merge', 'pkg:npm/lodash.merge'],
    ['a+b', 'pkg:npm/a%2Bb'],
    ['café', 'pkg:npm/caf%C3%A9'],
    // Review round two: the scope lowercases too; `_` is kept and npm collapses no separator.
    ['@CPG/Engine', 'pkg:npm/%40cpg/engine'],
    ['string_decoder', 'pkg:npm/string_decoder'],
    ['a--b', 'pkg:npm/a--b'],
    // encodeURIComponent keeps ! ' ( ) * raw; the purl keep class does not. ~ is kept, % encoded.
    ['a!b', 'pkg:npm/a%21b'],
    ["a'(b)*", 'pkg:npm/a%27%28b%29%2A'],
    ['a~b', 'pkg:npm/a~b'],
    ['a%b', 'pkg:npm/a%25b'],
    // Mutation round: a byte below 0x10 is still two hex digits.
    ['a\tb', 'pkg:npm/a%09b'],
  ])('%s -> %s', (name, purl) => {
    expect(makePackagePurl({ ecosystem: 'npm', name })).toBe(purl);
  });

  it.each([
    ['', 'empty'],
    ['@cpg', 'a scope with no name'],
    ['@/engine', 'an empty scope'],
    ['@cpg/', 'an empty name'],
    ['a/b', 'a slash outside a scope'],
    ['@a/b/c', 'two slashes'],
    ['x\u0000', 'U+0000'],
  ])('refuses %j (%s)', (name) => {
    expect(() => makePackagePurl({ ecosystem: 'npm', name })).toThrow(
      /^invalid package purl parts: /,
    );
  });
});

describe('makePackagePurl: pypi (PEP 503 normalized)', () => {
  it.each([
    ['requests', 'pkg:pypi/requests'],
    ['Acme_Core', 'pkg:pypi/acme-core'],
    ['zope.interface', 'pkg:pypi/zope-interface'],
    ['a__-._b', 'pkg:pypi/a-b'],
    ['Pillow', 'pkg:pypi/pillow'],
    ['a', 'pkg:pypi/a'],
    ['A', 'pkg:pypi/a'],
  ])('%s -> %s', (name, purl) => {
    expect(makePackagePurl({ ecosystem: 'pypi', name })).toBe(purl);
  });

  it('names pip treats as one project are one purl', () => {
    const purls = ['Foo_Bar', 'foo-bar', 'FOO.BAR', 'foo__bar'].map((name) =>
      makePackagePurl({ ecosystem: 'pypi', name }),
    );
    expect(new Set(purls)).toEqual(new Set(['pkg:pypi/foo-bar']));
  });

  it.each([
    ['', 'empty'],
    ['a/b', 'a slash'],
    ['-acme', 'a leading separator (PEP 508 names start and end alphanumeric)'],
    ['acme.', 'a trailing separator'],
    ['ac me', 'a space'],
    ['x\u0000', 'U+0000'],
    ['a+b', 'a character outside PEP 508'],
    ['caf\u00e9', 'non-ASCII'],
    ['@scope/x', 'an npm scope'],
  ])('refuses %j (%s)', (name) => {
    expect(() => makePackagePurl({ ecosystem: 'pypi', name })).toThrow(
      /^invalid package purl parts: /,
    );
  });
});

describe('makePackagePurl: parts', () => {
  it('refuses an unknown ecosystem and parts that are not an object', () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an outside value, as a producer bug sends one
    const bad = { ecosystem: 'cargo', name: 'serde' } as unknown as Parameters<
      typeof makePackagePurl
    >[0];
    expect(() => makePackagePurl(bad)).toThrow(/^invalid package purl parts: /);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above
    const none = null as unknown as Parameters<typeof makePackagePurl>[0];
    expect(() => makePackagePurl(none)).toThrow(/^invalid package purl parts: /);
  });

  it.each(['npm', 'pypi'])('refuses a %s name that is not a string, or none', (ecosystem) => {
    for (const parts of [{ ecosystem, name: 42 }, { ecosystem }]) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an outside value
      const bad = parts as unknown as Parameters<typeof makePackagePurl>[0];
      expect(() => makePackagePurl(bad)).toThrow(/^invalid package purl parts: /);
    }
  });

  it('one name in two ecosystems is two purls', () => {
    expect(makePackagePurl({ ecosystem: 'npm', name: 'yaml' })).not.toBe(
      makePackagePurl({ ecosystem: 'pypi', name: 'yaml' }),
    );
  });
});
