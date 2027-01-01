// C-RESOLVE, what only a Python file gives a resolver: its class statements, and the values a name or a
// receiver may hold. Types only; see ../contract.ts.

import type { WorkspacePath } from '@cpg/model';
import type { LookupImportBinding } from './module-bindings';

/** One class statement and the file whose channel holds it (DefinitionLookup.pythonSubclassCandidates). */
export interface LookupPythonClassEntry {
  readonly filePath: WorkspacePath;
  readonly pythonClass: LookupPythonClass;
}

/**
 * A Python file's class statements, as DefinitionLookup.pythonClasses gives them: C-EXTRACT's
 * PythonClasses, field for field (this contract imports types from @cpg/model alone, so the shape is
 * spelled again here; lookup.ts returning the extraction's object is what keeps the two in step).
 */
export interface LookupPythonClasses {
  readonly classes: readonly LookupPythonClass[];
  readonly renames: readonly { readonly imported: string; readonly local: string }[];
  readonly variables?: readonly LookupPythonVariable[];
  readonly givesBack?: readonly {
    readonly name: string;
    readonly bare?: true;
    readonly called?: true;
  }[];
  readonly script?: true;
}

/** C-EXTRACT's PythonValueType (BMO-265): `{}` is a value whose class the source does not name. */
export interface LookupPythonValueType {
  readonly parts?: readonly string[];
  readonly exact?: true;
  readonly named?: true;
  readonly classAt?: LookupPythonClass['position'];
  readonly args?: readonly LookupPythonValueType[];
  readonly binding?: LookupImportBinding;
  readonly declared?: readonly LookupPythonValueType[];
}
/** C-EXTRACT's PythonVariable (BMO-265): a module-level name and the values it may hold. */
export interface LookupPythonVariable {
  readonly name: string;
  readonly types: readonly LookupPythonValueType[];
  /** The attributes the file writes on the name (`x.m = f`): each hides a method. Absent when none. */
  readonly writes?: readonly string[];
}

/** One thing a name read can reach (C-EXTRACT PythonReach). */
export interface LookupPythonReach {
  readonly position?: { readonly row: number; readonly column: number };
  readonly fqn?: string;
  readonly binding?: LookupImportBinding;
  readonly builtin?: true;
  readonly fallback?: true;
  readonly unless?: readonly { readonly row: number; readonly column: number }[];
}

/** One class statement (C-EXTRACT PythonClass). */
export interface LookupPythonClass {
  readonly name: string;
  readonly position: { readonly row: number; readonly column: number };
  readonly typeFqn?: string;
  readonly container: 'module' | 'class' | 'function';
  readonly damaged?: true;
  readonly decorators: readonly LookupPythonDecorator[];
  readonly bases: readonly LookupPythonBase[];
  readonly metaclass?: LookupPythonBase;
  readonly members: readonly LookupPythonMember[];
  readonly writes: readonly string[];
  readonly dynamicWrites?: true;
  readonly classWrites?: readonly string[];
  readonly dynamicClassWrites?: true;
  readonly dynamicBody?: true;
}

/** One base or metaclass expression (C-EXTRACT PythonClassBase). */
export interface LookupPythonBase {
  readonly parts?: readonly string[];
  readonly subscript: boolean;
  readonly site?: string;
  readonly boundLocally?: true;
  readonly reaches?: readonly LookupPythonReach[];
}

/** One decorator (C-EXTRACT PythonDecorator). */
export interface LookupPythonDecorator {
  readonly parts?: readonly string[];
  readonly call: boolean;
}

/** One binding of a class body's own scope (C-EXTRACT PythonClassMember). */
export interface LookupPythonMember {
  readonly name: string;
  readonly kind: 'def' | 'class' | 'import' | 'annotation' | 'del' | 'assign';
  readonly conditional: boolean;
  readonly decorators?: readonly LookupPythonDecorator[];
  readonly fqn?: string;
  readonly node?: string;
  readonly receiver?: string;
  readonly captures?: readonly string[];
  readonly superGet?: true;
}
