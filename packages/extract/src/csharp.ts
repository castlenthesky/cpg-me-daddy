// The C# adapter (loop 13 decision 630, U12.2.1, sprint NET-2a): what a .cs file declares. Its namespaces
// name what they hold, its types are TYPE_DECLs, its methods, constructors, operators and written accessors
// METHODs, its fields, properties, events and enum members MEMBERs. Calls, imports and bases are U12.2.2's,
// and functions in a function body NET-2b's: `unextracted` says so on every FILE.

import type { WorkspacePath } from '@cpg/model';
import type { LanguageAdapter } from './contract';

// SEAT (NET-2a): declares nothing, and has no coverage to give.
export const csharpAdapter: LanguageAdapter = {
  grammarId: 'csharp',
  language: 'csharp',
  moduleRootType: 'compilation_unit',
  moduleName: (path: WorkspacePath) => path,
  classify: () => undefined,
  coverage: () => {
    throw new Error('SEAT: csharpAdapter.coverage (NET-2a)');
  },
};
