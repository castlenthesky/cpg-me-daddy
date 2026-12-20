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
 *   `binding` when given): C, EXACT for a call. Not when `variables` of G holds the first part (and no
 *   `binding` is given), or those of C's file hold C's name: the module assigns the name another value.
 * - else the readings of `declared`, when given.
 * - else, for an annotation, OUTSIDE when its first part is imported from a module that is not found, or
 *   G binds it nowhere (a builtin);
 * - else UNKNOWN: a call of anything but a class, whose result may be any object; a variable.
 *
 * ANSWER. Refused (the site keeps its reason) when some reading is UNKNOWN, when no class of the readings
 * gives m, or when m is private (`__m`: it names an attribute of the class around the call, not of C). A
 * class C gives the def that C's order finds for m, by PythonSelfRule's lookup, which refuses a member
 * that is no plain def, one that an assignment may hide, and any name an outside base may define first.
 * It is OPEN when that lookup is, or when the object may be of another class: for an EXACT value, a
 * workspace class of C's order defines `__new__`; for any other, a project class derived from C
 * overrides m (the self.m() rule), or C is itself a typing Protocol, which an object need not derive
 * from. The target is the first reading's that gives one: `resolved` at 0.8 when every reading gives
 * that same def and none is open, else `ambiguous` at 0.5 (one target among several).
 *
 * An imported name that nothing else in the file binds, and whose SYMBOL is a module-level variable of
 * file G, is answered the same way from G's `variables`, unless the site carries a pythonReceiver or
 * the variable's `writes` hold m.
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
