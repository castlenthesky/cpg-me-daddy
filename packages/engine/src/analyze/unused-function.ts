/**
 * unused-function (loop 13 decisions 598 and 625): a function that nothing outside the tests calls or
 * uses. Test files are not in the graph, so one that only a test uses is a finding too.
 *
 * No CALLS or REFERENCES edge says little by itself: a call the extractor does not reach, or the resolver
 * cannot link, leaves none. So the rule also asks whether any code writes the function's name
 * (METHOD.name_unread, MODULE.private_names and MANIFEST.private_names), whatever the graph made of the
 * place that does. A name nobody writes cannot be called.
 *
 * One METHOD at a time, distinct by id. Not looked at, nor counted: a METHOD that DEFINES no SYMBOL (a
 * callback, an object literal's member), a `bodiless` one, and one with a CALLS or REFERENCES edge into a
 * SYMBOL it DEFINES. Each other one is a finding, unless the graph cannot know that it is unused: then it
 * is counted in `skipped.METHOD` under the first of these that holds.
 * - `constructor`: kind constructor. Its use is a use of the class.
 * - `accessor`: kind getter or setter. A property read is no CALL.
 * - `python-dunder`: a Python name that starts and ends with `_` (`__call__`, `_repr_html_`): the runtime
 *   or a protocol calls it by that name. So do LLDB `__lldb_init_module` and Jupyter `_jupyter_*` and
 *   `_load_jupyter_*`.
 * - `public-member`: a TYPE_DECL DECLARES it, and its name does not start with `#` (in Python, `_`). Any
 *   code that holds the object reaches it, TypeScript's `private` too (`x['m']`).
 * - `exported`: METHOD.exported, when no TYPE_DECL DECLARES it. Code outside the workspace may import it.
 * - `object-member`: METHOD.inline: whoever holds the object calls it.
 * - `unread-file`: its FILE is missing, is not `ready` or has a `syntax_error`: a use may be lost there.
 * - `decorated`: a Python function whose declaration, or whose class's, starts on a line above its name:
 *   a decorator may register it.
 * - `name-read`: no METHOD.name_unread: some code of its own file names it, or may.
 * The rest is for a Python function that another file can name, one no METHOD DECLARES:
 * - `unread-file`: some Python FILE has no MODULE or status `error`, or some pypi MANIFEST has status
 *   `error`: that file may be the one that names it.
 * - `name-read-elsewhere`: some MODULE's or MANIFEST's private_names holds the name, or a start of it
 *   (`_on*` for `_on_save` and `_on`). So it does for the other spelling of a mangled name: `_C__m` for a
 *   method `__m` of class C, as Python calls it outside C, and `__m` for a method `_B__m`, as class B does.
 *   Or, for a method, the private_names of a file with a related class hold `*`.
 * - `decorated`: for a method, a related class has a decorator: it is handed what the class inherits, and
 *   what it returns may be another class.
 * - `outside-base`: for a method, a related class may have a base outside the workspace: code there may
 *   call the method as a hook.
 *
 * Related to a class are itself, every class below it, and every class above one of these: one object may
 * be of them all, so the code of each may call the method (a mixin's hook, by the base beside it).
 * A class may have a base outside when
 * - `bases_complete` is not true, or a base names no class of the workspace. `object` calls no hook, nor do
 *   `ABC` and `Generic` where the file imports them, or the module they are dotted on, from `abc`, `typing`
 *   or `typing_extensions`.
 * - its file also imports its name: which of the two a base means depends on what ran
 *   (`if new: from lib import Base`, `else: class Base`).
 * - another class has a base of its name, dotted or not, that names no class of the workspace: it may be
 *   this one, with others beside it.
 *
 * The finding: at the name, the METHOD its one node id,
 * `unused function: nothing outside the tests calls or uses <displayName>`.
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, RuleOutcome } from './types';

// SEAT (sprint 13U): finds nothing yet.
export function unusedFunctions(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  return { findings: [], skipped: {} };
}
