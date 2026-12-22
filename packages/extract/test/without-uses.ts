// For the tests about the other kinds of ref site: uses.test.ts lists the uses.
import type { ExtractedFile } from '../src/contract';

/** `file` less its ref sites of kind `reference` (loop 13 decision 596). */
export const withoutUses = (file: ExtractedFile): ExtractedFile => ({
  ...file,
  refSites: file.refSites.filter((site) => site.kind !== 'reference'),
});
