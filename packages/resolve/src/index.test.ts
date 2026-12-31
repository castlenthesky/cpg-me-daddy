import { describe, expect, it } from 'vitest';
import * as contract from './contract';
import * as api from './index';

// contract.ts stays types only (check-deps rule 7 limits its imports; this guards its exports). The
// front door exports exactly the runtime values of U6c.1a, U6c.1b's PythonPathResolver, U8.1.1's
// BasedpyrightResolver, the LSP transport, U6c.1-ts's TsPathResolver (controller decision 205) and
// applyFile with its tallies, and the DefinitionIndex a watch keeps (loop 13 decision 606).
describe('@cpg/resolve front door', () => {
  it('contract.ts has no runtime exports', () => {
    expect(Object.keys(contract)).toEqual([]);
  });

  it('index exports the resolver core, python-path, ts-path, basedpyright, ts-checker (decision 546), ty (loop 15 decision 676) and the LSP transport, nothing else at runtime', () => {
    expect(new Set(Object.keys(api))).toEqual(
      new Set([
        'applyFile',
        'applyResolutions',
        'reportOf',
        'sumTallies',
        'ChainResolver',
        'createDefinitionLookup',
        'DefinitionIndex',
        'NullResolver',
        'PythonPathResolver',
        'TsPathResolver',
        'BasedpyrightResolver',
        'TsCheckerResolver',
        'unresolved',
        'createLspConnection',
        'createFrameDecoder',
        'encodeMessage',
        'pythonOutside',
        'tsOutside',
        // Loop 15 decision 676 (sprint 15A): the ty link and what the engine needs to build it.
        'TyResolver',
        'TY_VERSION',
        'tyOutside',
        'tySearch',
        // Sprint 15C, decision 728: the folders a script's imports are read from.
        'modulesBesideScripts',
      ]),
    );
  });
});
