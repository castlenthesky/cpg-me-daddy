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
 *   or a protocol calls it by that name.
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
 *   (`_on_*` for `_on_save`), or, for a method `__m` of class C, `_C__m`, what Python calls it outside C.
 * - `outside-base`: a method of a class with a base outside the workspace, or below a class with one
 *   (`bases_complete` false counts as one): code there may call it as a hook. `object`, `ABC` and
 *   `Generic`, dotted or not, call none.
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
