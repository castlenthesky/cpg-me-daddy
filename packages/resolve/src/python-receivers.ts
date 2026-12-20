// python-path's rule for `x.m()` where the source names x's class (BMO-265, controller decision 506).
import type { WorkspacePath } from '@cpg/model';
import type { LookupPythonValueType, RefSite, Resolution } from './contract';

/**
 * `x.m()` where the source names x's class (C-EXTRACT's pythonReceiver and PythonClasses.variables). It
 * runs after PythonSelfRule refused the site, and shares its class model: the same linearization, member
 * lookup and override test.
 *
 * READING a value written in file G:
 * - `{}`: UNKNOWN. With `args`: the readings of `args` when `parts` names typing's (or
 *   typing_extensions') Optional, Union, Annotated, Final or ClassVar in G, else UNKNOWN.
 * - `parts` names one undamaged class C of the workspace (as a class base written in G would; through
 *   `binding` when given): C, EXACT for a call.
 * - else the readings of `declared`, when given.
 * - else OUTSIDE when the first part is imported from a module that is not found, or G binds it nowhere
 *   (a builtin); else UNKNOWN: a function's result, a variable, a factory.
 *
 * ANSWER. Refused (the site keeps `receiver-unknown`) when some reading is UNKNOWN, or no class of the
 * readings gives m. A class C gives the def that C's order finds for m, by PythonSelfRule's lookup, which
 * refuses a member that is no plain def, one that an assignment may hide, and any name an outside base
 * may define first. It is OPEN when that lookup is, or when the object may be of another class: not
 * EXACT, or a workspace class of C's order defines `__new__`, which may return another object; and then either a project class derived
 * from C overrides m (the self.m() rule), or C is itself a typing Protocol, which an object need not
 * derive from. The target is the first reading's that gives one: `resolved` at 0.8 when every reading
 * gives that same def and none is open, else `ambiguous` at 0.5 (one target among several).
 *
 * An imported name whose SYMBOL is a module-level variable of file G is answered the same way from G's
 * `variables`, unless the site carries a pythonReceiver.
 */
// SEAT (BMO-265): every site is refused, and python-path does not ask it yet.
export class PythonReceiverRule {
  answer(
    _ref: RefSite,
    _g: WorkspacePath,
    _types: readonly LookupPythonValueType[],
  ): Resolution | undefined {
    return undefined;
  }
}
