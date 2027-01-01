// @cpg/extract, the C-EXTRACT seam. REAL: createExtractor (python, typescript, tsx and, since BMO-170
// part 1, javascript; any other grammar fails grammar-unsupported), sealExtractedFiles and moduleNamesOf.
// Not `export type *`: the pinned grammar reads it as damaged (C-PARSE decision 345; self-index.test.ts).
export * from './contract';
export { sealExtractedFiles } from './digest';
export { createExtractor } from './extractor';
export { moduleNamesOf } from './module-names';
