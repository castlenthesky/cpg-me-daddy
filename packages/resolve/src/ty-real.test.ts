// C-RESOLVE on the REAL ty (the U8 gate: "the suite is green against the real resolver"), over a scratch root. What ty
// answers in a workspace is packages/engine/src/engine-ty-real.test.ts's and engine-ty-ladder.test.ts's. The binary is
// CPG_TY: CI fails without it, elsewhere the suite is skipped, the reason in its title. Every expected place is a name
// read off the text below by hand.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { nodeHost, type RecordingHost } from '../test/node-host';
import { SUITE_DEFINITIONS, suiteFixture, verifyResolverContract } from '../test/resolver-contract';
import type { DefinitionLookup, RefSite } from './contract';
import { TyResolver } from './ty';

const TY = process.env['CPG_TY'] ?? '';

const roots: string[] = [];
const hosts: RecordingHost[] = [];
const made: TyResolver[] = [];
afterEach(async () => {
  await Promise.all(made.splice(0).map((r) => r.close()));
  for (const host of hosts.splice(0)) for (const handle of host.handles) handle.kill();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'cpg-ty-real-'));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
}

function resolver(): TyResolver {
  const host = nodeHost();
  hosts.push(host);
  const link = new TyResolver({
    host,
    command: [TY, 'server'],
    readText: (path) => readFile(path, 'utf8'),
    realpath: (path) => realpath(path),
    budget: { perSiteMs: 20_000, perFileMs: 60_000, warmupMs: 20_000 },
    search: { extraPaths: [], misread: new Map() },
    onWarning: () => {},
  });
  made.push(link);
  return link;
}

describe.skipIf(TY === '' && process.env['CI'] === undefined)(
  'the real ty (skipped when CPG_TY does not name it)',
  () => {
    it(
      'passes the C-RESOLVE suite on its fixture, written to disk',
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
        expect(await verifyResolverContract('ty (real)', resolver, fixture)).toEqual([]);
        // The cases are not vacuous: ty answers what the text says.
        const link = resolver();
        await link.open(fixture.workspace);
        const { resolutions } = await link.resolve(f.filePath, f.refs);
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

    it(
      'is given a text that changed: a call only the edit adds goes to the edit',
      { timeout: 60_000 },
      async () => {
        const app = wsPath('app.py');
        const root = workspace({ 'app.py': 'x = 1\n' });
        const definitions: DefinitionLookup = {
          ...SUITE_DEFINITIONS,
          isIndexed: (path) => path === app,
          hasSymbol: (fqn) => fqn === '`app.py`/extra().',
          symbolAt: (path, row, column) =>
            path === app && row === 3 && column === 4 ? '`app.py`/extra().' : undefined,
        };
        const call: RefSite = {
          id: 'extra',
          nodeId: 'extra',
          filePath: app,
          kind: 'call',
          scope: '$root',
          position: { row: 7, column: 0 },
          nameParts: ['extra'],
        };
        const link = resolver();
        await link.open({ rootPath: root, definitions });
        const before = await link.resolve(app, [call]);
        expect(before.resolutions.map(({ status }) => status)).toEqual(['unresolved']);
        await link.fileChanged(app, 'x = 1\n\n\ndef extra():\n    return 1\n\n\nextra()\n');
        const after = await link.resolve(app, [call]);
        expect(after.resolutions).toMatchObject([
          { status: 'resolved', target: { fqn: '`app.py`/extra().', filePath: app } },
        ]);
      },
    );
  },
);
