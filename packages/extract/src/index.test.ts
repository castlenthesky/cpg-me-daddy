import { describe, expect, it } from 'vitest';
import * as contract from './contract';
import * as api from './index';

// contract.ts stays types only (check-deps rule 7 limits its imports; this guards its exports). The
// front door exports the extractor, the seal and what a text names as modules (C-WATCH INV-36: a stub is no
// code to extract, and the watch follows its imports), and nothing else (the builder, the digests and the
// adapters are internal).
describe('@cpg/extract front door', () => {
  it('contract.ts has no runtime exports', () => {
    expect(Object.keys(contract)).toEqual([]);
  });

  it('index exports createExtractor, moduleNamesOf and sealExtractedFiles only', () => {
    expect(Object.keys(api).toSorted()).toEqual([
      'createExtractor',
      'moduleNamesOf',
      'sealExtractedFiles',
    ]);
  });
});
