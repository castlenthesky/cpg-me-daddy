// BasedpyrightResolver against the REAL basedpyright-langserver (the root devDependency, 1.40.2;
// decision 174c/d) over test/fixtures/basedpyright, copied to a fresh temporary root. Every expected
// target is the definition's name token, read off the fixture's source by hand; the resolver is never
// run to produce one. Skipped, with the reason in its title, only when the binary is absent.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { nodeHost, type RecordingHost } from '../test/node-host';
import { SUITE_DEFINITIONS, suiteFixture, verifyResolverContract } from '../test/resolver-contract';
import { BasedpyrightResolver } from './basedpyright';
import type { DefinitionLookup, RefKind, RefSite, Resolution } from './contract';

const BIN = join(__dirname, '../../../node_modules/.bin/basedpyright-langserver');
const FIXTURE = join(__dirname, '../test/fixtures/basedpyright');
const GENEROUS = { perSiteMs: 20_000, perFileMs: 60_000, warmupMs: 20_000 };
const INDEXED = new Set(['app.py', 'shapes.py']);
/**
 * The fixture's definition points, read off its source by hand: each MODULE at 0:0 and each def's or
 * class's name token (C-RESOLVE symbolAt, exact since decision 193). app.py 17:4 is `def extra():`,
 * which only the fileChanged edit adds (the engine re-extracts the file; this table stands in).
 */
const POINTS = new Map([
  ['shapes.py 0:0', '`shapes.py`/'],
  ['shapes.py 0:6', '`shapes.py`/Shape#'],
  ['shapes.py 1:8', '`shapes.py`/Shape#area().'],
  ['shapes.py 5:6', '`shapes.py`/Square#'],
  ['shapes.py 6:8', '`shapes.py`/Square#__init__().'],
  ['shapes.py 9:8', '`shapes.py`/Square#area().'],
  ['shapes.py 13:4', '`shapes.py`/make().'],
  ['app.py 0:0', '`app.py`/'],
  ['app.py 3:4', '`app.py`/total().'],
  ['app.py 7:4', '`app.py`/main().'],
  ['app.py 17:4', '`app.py`/extra().'],
]);
// Round two (review of cd88522): hasSymbol holds for every fqn POINTS names, as the real lookup's does
// for every fqn its symbolAt names (C-EXTRACT I9), so each target satisfies INV-13.
const POINT_FQNS = new Set(POINTS.values());
const LOOKUP: DefinitionLookup = {
  ...SUITE_DEFINITIONS,
  isIndexed: (p) => INDEXED.has(p),
  hasSymbol: (fqn) => POINT_FQNS.has(fqn) || SUITE_DEFINITIONS.hasSymbol(fqn),
  symbolAt: (p, row, column) => POINTS.get(`${p} ${String(row)}:${String(column)}`),
};

const roots: string[] = [];
const hosts: RecordingHost[] = [];
const made: BasedpyrightResolver[] = [];
afterEach(async () => {
  for (const r of made.splice(0)) await r.close();
  for (const h of hosts.splice(0)) for (const handle of h.handles) handle.kill();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace(files: Readonly<Record<string, string>> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'cpg-basedpyright-'));
  roots.push(root);
  cpSync(FIXTURE, root, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
}

function resolver(): { readonly resolver: BasedpyrightResolver; readonly host: RecordingHost } {
  const host = nodeHost();
  hosts.push(host);
  const r = new BasedpyrightResolver({
    host,
    command: [BIN, '--stdio'],
    readText: (path) => readFile(path, 'utf8'),
    realpath: (path) => realpath(path),
    budget: GENEROUS,
  });
  made.push(r);
  return { resolver: r, host };
}

function site(file: string, row: number, column: number, kind: RefKind = 'call'): RefSite {
  const id = `${file}@${String(row)}:${String(column)}:${kind}`;
  const filePath = wsPath(file);
  return {
    id,
    nodeId: id,
    filePath,
    kind,
    scope: '$root',
    position: { row, column },
    nameParts: ['x'],
  };
}

/** status, reason, definition, confidence, then the target fqn (decision 193), each `-` when absent. */
const line = (r: Resolution): string => {
  const d = r.definition;
  const at =
    d === undefined ? '-' : `${d.filePath} ${String(d.position.row)}:${String(d.position.column)}`;
  return `${r.status} ${r.reason ?? '-'} ${at} ${String(r.confidence)} ${r.target?.fqn ?? '-'}`;
};

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300 && !condition(); i += 1) await new Promise((r) => setTimeout(r, 20));
  if (!condition()) throw new Error(`timed out waiting for ${what}`);
}

/** app.py's sites, each with the answer its source text gives (shapes.py's name tokens). */
const APP: readonly (readonly [RefSite, string])[] = [
  [site('app.py', 0, 19, 'import'), 'resolved - shapes.py 0:6 1 `shapes.py`/Shape#'], // Shape
  [site('app.py', 0, 26, 'import'), 'resolved - shapes.py 5:6 1 `shapes.py`/Square#'], // Square
  [site('app.py', 0, 34, 'import'), 'resolved - shapes.py 13:4 1 `shapes.py`/make().'], // make
  [site('app.py', 3, 4), 'unresolved self - 0 -'], // `total` in its own def
  [site('app.py', 4, 17), 'resolved - shapes.py 1:8 1 `shapes.py`/Shape#area().'], // s.area(), s: Shape
  [site('app.py', 8, 9), 'resolved - shapes.py 13:4 1 `shapes.py`/make().'], // make(2)
  // sq.area(): make returns a Square
  [site('app.py', 9, 7), 'resolved - shapes.py 9:8 1 `shapes.py`/Square#area().'],
  // sq is bound by `sq = make(2)`, a local of main: no definition's point (decision 193), so
  // no-definition, never main() around it
  [site('app.py', 9, 4, 'receiver'), 'unresolved no-definition - 0 -'],
  [site('app.py', 9, 4, 'receiver-type'), 'resolved - shapes.py 5:6 1 `shapes.py`/Square#'], // Square
  [site('app.py', 10, 11), 'resolved - shapes.py 0:6 1 `shapes.py`/Shape#'], // Shape()
  [site('app.py', 11, 9), 'resolved - shapes.py 1:8 1 `shapes.py`/Shape#area().'], // base.area()
  [site('app.py', 12, 4), 'resolved - shapes.py 5:6 1 `shapes.py`/Square#'], // Square(3)
  // Square(3).area()
  [site('app.py', 12, 14), 'resolved - shapes.py 9:8 1 `shapes.py`/Square#area().'],
  [site('app.py', 13, 4), 'unresolved no-definition - 0 -'], // print: typeshed, outside the workspace
  [site('app.py', 13, 10), 'resolved - app.py 3:4 1 `app.py`/total().'], // total
  [site('app.py', 14, 4), 'unresolved no-definition - 0 -'], // undefined_name
];

describe.skipIf(!existsSync(BIN))(
  'the real basedpyright-langserver (skipped when node_modules/.bin/basedpyright-langserver is absent: run bun install)',
  () => {
    it(
      'answers receiver-typed calls, imports, receivers and the misses as the source says',
      { timeout: 60_000 },
      async () => {
        const root = workspace();
        const { resolver: r } = resolver();
        await r.open({ rootPath: root, definitions: LOOKUP });
        const app = await r.resolve(
          wsPath('app.py'),
          APP.map(([s]) => s),
        );
        expect(app.resolutions.map(line)).toEqual(APP.map(([, expected]) => expected));
        expect(app.diagnostics).toMatchObject({
          backend: 'ready',
          degraded: false,
          timedOutSites: 0,
        });
        const shapes = await r.resolve(wsPath('shapes.py'), [
          site('shapes.py', 5, 13, 'base'),
          site('shapes.py', 14, 11),
        ]);
        expect(shapes.resolutions.map(line)).toEqual([
          'resolved - shapes.py 0:6 1 `shapes.py`/Shape#', // class Square(Shape)
          'resolved - shapes.py 5:6 1 `shapes.py`/Square#', // return Square(side)
        ]);
        expect(r.status()).toEqual({ resolverId: 'basedpyright', state: 'ready', restarts: 0 });
      },
    );

    it(
      'fileChanged forwards the new text: a call only the edit adds resolves into the edit',
      { timeout: 60_000 },
      async () => {
        const root = workspace();
        const { resolver: r } = resolver();
        await r.open({ rootPath: root, definitions: LOOKUP });
        const app = wsPath('app.py');
        const call = site('app.py', 21, 0);
        expect((await r.resolve(app, [call])).resolutions.map(line)).toEqual([
          'unresolved no-definition - 0 -',
        ]);
        const edited = `${readFileSync(join(root, 'app.py'), 'utf8')}\n\ndef extra():\n    return 1\n\n\nextra()\n`;
        await r.fileChanged(app, edited);
        expect((await r.resolve(app, [call])).resolutions.map(line)).toEqual([
          'resolved - app.py 17:4 1 `app.py`/extra().',
        ]);
      },
    );

    it(
      'kill the subprocess 3 times: permanently degraded, every site backend-unavailable (INV-23)',
      { timeout: 60_000 },
      async () => {
        const root = workspace();
        const { resolver: r, host } = resolver();
        await r.open({ rootPath: root, definitions: LOOKUP });
        expect(
          (
            await r.resolve(wsPath('app.py'), [APP[5]?.[0] ?? site('app.py', 8, 9)])
          ).resolutions.map(line),
        ).toEqual(['resolved - shapes.py 13:4 1 `shapes.py`/make().']);
        for (const n of [0, 1, 2]) {
          await until(() => host.handles.length > n, `server ${String(n)}`);
          host.handles[n]?.kill();
          await until(() => host.exits.length > n, `exit ${String(n)}`);
        }
        const { resolutions, diagnostics } = await r.resolve(wsPath('app.py'), [
          site('app.py', 8, 9),
          site('app.py', 9, 7),
        ]);
        expect(resolutions.map((x) => x.reason)).toEqual([
          'backend-unavailable',
          'backend-unavailable',
        ]);
        expect(diagnostics).toMatchObject({ backend: 'degraded', degraded: true });
        expect(r.status()).toMatchObject({
          state: 'degraded',
          restarts: 2,
          lastError: { message: 'language server exited with code null' },
        });
        expect(host.handles).toHaveLength(3);
      },
    );

    it(
      'C-RESOLVE suite green against the real resolver (U8 gate) on the suite fixture written to disk',
      { timeout: 180_000 },
      async () => {
        const root = workspace({
          'm.py': [
            'from util import helper',
            'import os',
            'from util import *',
            'def main():',
            '    helper()',
            "    print('x')",
            '    g.greet()',
            '    missing()',
            '    main()',
            'x = 1',
            'y = 2',
            'z = 3',
            'w = 4',
            'class K(helper):',
            '    pass',
            'v = 5',
            '',
          ].join('\n'),
          'util.py': 'def helper():\n    return 1\n',
        });
        const f = suiteFixture();
        const fixture = { ...f, workspace: { ...f.workspace, rootPath: root } };
        const problems = await verifyResolverContract(
          'basedpyright (real)',
          () => resolver().resolver,
          fixture,
        );
        expect(problems).toEqual([]);
        const { resolver: r } = resolver();
        await r.open(fixture.workspace);
        const { resolutions } = await r.resolve(f.filePath, f.refs);
        expect(
          resolutions.filter((x) => x.status === 'resolved').map((x) => x.definition?.filePath),
        ).toEqual([
          'util.py', // from util import helper
          'util.py', // helper()
          'm.py', // main()
          'util.py', // class K(helper)
        ]);
      },
    );
  },
);
