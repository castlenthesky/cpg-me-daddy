// BMO-154 unit 1 (controller decisions 171, 172d-f): the native parser's loader and its trees'
// lifetime. Expected values come from the brief and the spike's findings, never from the addon:
// two platforms only (decision 170) with no fallback, a typed error that names the host and the
// supported platforms, the addon's directory as an absolute argument (as runtimeDir, I10), and a
// fresh node object per access (spike 66 finding 4). Equivalence with web-tree-sitter is
// native-equivalence.test.ts.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  loadNativeParser,
  NATIVE_ADDONS,
  NativeParserLoadError,
  type NativeParser,
} from './native';
import type { NativeSyntaxNode } from './native-node';

/** Where `bun run build:native` puts the host's addon (tools/build-native.mjs). */
const ADDON_DIR = join(__dirname, '../native/dist');
const EXPORTS = ['languages', 'kinds', 'fields', 'parse', 'fill'];
const HOST = `${process.platform}-${process.arch}`;
const temp = mkdtempSync(join(tmpdir(), 'cpg-native-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** An object with every export the loader checks for, each a function; `without` leaves one out. */
function fakeBinding(without?: string): Record<string, () => unknown> {
  const binding: Record<string, () => unknown> = {};
  for (const name of EXPORTS) if (name !== without) binding[name] = () => [];
  if (without !== 'languages') binding['languages'] = () => ['python'];
  return binding;
}

/** loadNativeParser on a chosen host, recording what it asked `load` for. */
function loadOn(host: string, dir: string, answer: (file: string) => unknown) {
  const files: string[] = [];
  const [platform = '', arch = ''] = host.split('-');
  const attempt = () =>
    loadNativeParser({
      dir,
      platform,
      arch,
      load: (file) => {
        files.push(file);
        return answer(file);
      },
    });
  return { attempt, files };
}

function caught(attempt: () => unknown): unknown {
  try {
    attempt();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** The typed error: its reason and host. Every message also names both supported platforms. */
const loadError = (reason: string, platform: string) =>
  expect.objectContaining({
    name: 'NativeParserLoadError',
    reason,
    platform,
    message: expect.stringMatching(/linux-x64[\s\S]*darwin-arm64|darwin-arm64[\s\S]*linux-x64/),
  });
/** The fragments the error's message lacks. */
const missing = (error: unknown, ...fragments: string[]): string[] =>
  fragments.filter((f) => !(error instanceof Error && error.message.includes(f)));

describe('the platform table (decision 170)', () => {
  it('names one addon file for each of the two supported platforms, and no other platform', () => {
    expect(NATIVE_ADDONS).toEqual({
      'linux-x64': 'cpg_parse.linux-x64-gnu.node',
      'darwin-arm64': 'cpg_parse.darwin-arm64.node',
    });
  });

  it.each([['win32-x64'], ['linux-arm64'], ['darwin-x64'], ['linux-ia32'], ['freebsd-x64']])(
    '%s has no addon: a typed error naming it and the supported platforms, nothing loaded',
    (host) => {
      const { attempt, files } = loadOn(host, temp, () => fakeBinding());
      const error = caught(attempt);
      expect(error).toBeInstanceOf(NativeParserLoadError);
      expect(error).toEqual(loadError('unsupported-platform', host));
      expect(missing(error, host, 'linux-x64', 'darwin-arm64')).toEqual([]);
      expect(files).toEqual([]);
    },
  );

  it.each([
    ['linux-x64', 'cpg_parse.linux-x64-gnu.node'],
    ['darwin-arm64', 'cpg_parse.darwin-arm64.node'],
  ])('%s loads <dir>/%s, once, and nothing else', (host, file) => {
    const { attempt, files } = loadOn(host, temp, () => fakeBinding());
    expect(attempt().languages).toEqual(['python']);
    expect(files).toEqual([join(temp, file)]);
  });
});

describe('the directory and the file', () => {
  it('an unsupported host is refused before its directory is looked at', () => {
    const { attempt, files } = loadOn('win32-x64', 'native/dist', () => fakeBinding());
    expect([caught(attempt), files]).toEqual([loadError('unsupported-platform', 'win32-x64'), []]);
  });

  it.each([['native/dist'], ['./dist'], ['']])(
    "a relative or empty directory ('%s') is refused before anything is loaded (as I10)",
    (dir) => {
      const { attempt, files } = loadOn('linux-x64', dir, () => fakeBinding());
      const error = caught(attempt);
      expect(error).toEqual(loadError('not-absolute', 'linux-x64'));
      expect(missing(error, 'absolute', `'${dir}'`)).toEqual([]);
      expect(files).toEqual([]);
    },
  );

  it('a load that throws is load-failed, naming the file, the host, the supported ones and the cause', () => {
    const cause = new Error('dlopen said no');
    const { attempt } = loadOn('darwin-arm64', temp, () => {
      throw cause;
    });
    const error = caught(attempt);
    expect(error).toEqual(loadError('load-failed', 'darwin-arm64'));
    expect(error).toHaveProperty('cause', cause);
    const file = join(temp, 'cpg_parse.darwin-arm64.node');
    expect(missing(error, file, 'darwin-arm64', 'linux-x64', 'dlopen said no')).toEqual([]);
  });

  it.each(EXPORTS)('an addon without %s() is load-failed, naming the file', (name) => {
    const { attempt } = loadOn('linux-x64', temp, () => fakeBinding(name));
    const error = caught(attempt);
    expect(error).toEqual(loadError('load-failed', 'linux-x64'));
    expect(missing(error, join(temp, 'cpg_parse.linux-x64-gnu.node'))).toEqual([]);
  });

  it.each([[undefined], [null], ['cpg_parse'], [42]])(
    'a load answering %s is load-failed',
    (value) => {
      const { attempt } = loadOn('linux-x64', temp, () => value);
      expect(caught(attempt)).toEqual(loadError('load-failed', 'linux-x64'));
    },
  );

  it("on this host, a directory without the addon is load-failed (Node's own loader)", () => {
    const error = caught(() => loadNativeParser({ dir: temp }));
    expect(error).toEqual(loadError('load-failed', HOST));
    expect(missing(error, join(temp, NATIVE_ADDONS[HOST] ?? ''))).toEqual([]);
  });

  it('on this host, a file that is not a shared library is load-failed', () => {
    const dir = mkdtempSync(join(temp, 'junk-'));
    writeFileSync(join(dir, NATIVE_ADDONS[HOST] ?? 'none'), 'not a shared library');
    expect(caught(() => loadNativeParser({ dir }))).toEqual(loadError('load-failed', HOST));
  });
});

describe("the built addon on this host (bun run build:native's output)", () => {
  let parser: NativeParser;
  beforeAll(() => {
    parser = loadNativeParser({ dir: ADDON_DIR });
  });

  it('loads with no options but the directory, and compiles in python only (unit 1)', () => {
    expect(parser.languages).toEqual(['python']);
  });

  it.each([['typescript'], ['tsx'], ['javascript'], ['Python'], ['']])(
    "has no grammar for '%s': undefined, not a throw",
    (language) => {
      expect(parser.parse(language, 'x = 1\n')).toBeUndefined();
    },
  );

  it('parses empty source to an empty module', () => {
    const tree = parser.parse('python', '');
    expect([tree?.root.type, tree?.root.startIndex, tree?.root.endIndex]).toEqual(['module', 0, 0]);
    expect(tree?.root.namedChildren).toEqual([]);
    tree?.release();
  });

  it('a syntax error is still a tree: the root is walkable and has an error (I22)', () => {
    const tree = parser.parse('python', 'def broken(:\n    pass\n');
    expect([tree?.root.type, tree?.root.hasError, tree?.root.children.length]).toEqual([
      'module',
      true,
      1,
    ]);
    tree?.release();
  });

  it("a long leaf's text is whole, never truncated (I21)", () => {
    const literal = `"${'ab'.repeat(5000)}"`;
    const tree = parser.parse('python', `x = ${literal}\n`);
    const right = tree?.root.namedChildren[0]?.namedChildren[0]?.childForFieldName('right');
    expect([right?.type, right?.text]).toEqual(['string', literal]);
    tree?.release();
  });

  it('the same source parses to the same tree every time (I33)', () => {
    const source = 'class A:\n    def m(self, x=[1, (2,)]):\n        return {x: y for y in x}\n';
    const shape = () => {
      const tree = parser.parse('python', source);
      const out: string[] = [];
      const walk = (n: NativeSyntaxNode) => {
        out.push(`${n.type}@${n.startIndex}-${n.endIndex}`);
        for (const kid of n.children) walk(kid);
      };
      if (tree) walk(tree.root);
      tree?.release();
      return out;
    };
    const first = shape();
    expect([first.length > 30, shape()]).toEqual([true, first]);
  });

  it('makes a fresh node object, and a fresh array, on every access (spike 66 finding 4)', () => {
    const tree = parser.parse('python', 'x = 1\n');
    const root = tree?.root;
    expect(root?.namedChildren).not.toBe(root?.namedChildren);
    expect(root?.namedChildren[0]).not.toBe(root?.namedChildren[0]);
    const statement = root?.namedChildren[0]?.namedChildren[0];
    expect(statement?.childForFieldName('left')).not.toBe(statement?.childForFieldName('left'));
    expect(statement?.childForFieldName('left')?.text).toBe('x');
    tree?.release();
  });

  it('a tree nobody released keeps its own nodes while later files parse', () => {
    const first = parser.parse('python', 'first = 1\n');
    const second = parser.parse('python', 'def second(): pass\n');
    const third = parser.parse('python', 'class Third: pass\n');
    expect([first?.root.text, second?.root.text, third?.root.text]).toEqual([
      'first = 1\n',
      'def second(): pass\n',
      'class Third: pass\n',
    ]);
    expect(first?.root.namedChildren.map((n) => n.type)).toEqual(['expression_statement']);
    for (const tree of [first, second, third]) tree?.release();
  });

  it('release is idempotent: a second release does not hand a live tree its table', () => {
    const early = parser.parse('python', 'early = 0\n');
    early?.release();
    const live = parser.parse('python', 'live = 1\n');
    early?.release();
    const later = parser.parse('python', 'def later(): return 2\n');
    expect(live?.root.namedChildren[0]?.text).toBe('live = 1');
    expect(later?.root.namedChildren[0]?.type).toBe('function_definition');
    live?.release();
    later?.release();
  });

  it('a file larger than any before it parses whole, and a small one after it too', () => {
    const lines = 'value = [1, 2, 3]\n'.repeat(4000);
    const big = parser.parse('python', lines);
    const statements = big?.root.namedChildren ?? [];
    expect([statements.length, statements.at(-1)?.startPosition, big?.root.endIndex]).toEqual([
      4000,
      { row: 3999, column: 0 },
      lines.length,
    ]);
    big?.release();
    const small = parser.parse('python', 'z = 9\n');
    expect(small?.root.namedChildren.map((n) => n.text)).toEqual(['z = 9']);
    small?.release();
  });
});
