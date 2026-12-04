// The engine's reading of TypeScript project configuration (U6c.1-ts-config part 1, sprint 87,
// controller decision 214 (a), (b), (c), (f)): the tsconfig*.json and package.json files the walk
// admitted, parsed here, in the composition root, and handed to the chain's links as data
// (`TsProjectConfig`, @cpg/resolve). No I/O: the walk and the watch hand over the bytes.
import type { WorkspacePath } from '@cpg/model';
import type { JsonValue, TsProjectConfig } from '@cpg/resolve';

/**
 * Whether the walk's file at `path` is configuration the engine reads: its last segment is
 * `package.json`, or starts with `tsconfig` and ends with `.json` (`tsconfig.json`,
 * `tsconfig.base.json`, `tsconfig-build.json`).
 */
export function isTsProjectFile(path: WorkspacePath): boolean {
  throw new Error(`SEAT: isTsProjectFile(${path}) is sprint 87 part 1's`);
}

/**
 * The file's bytes as UTF-8 text, a leading byte order mark dropped; `undefined` when they are not
 * valid UTF-8.
 */
export function decodeConfigText(bytes: Uint8Array): string | undefined {
  throw new Error(`SEAT: decodeConfigText(${String(bytes.length)} bytes) is sprint 87 part 1's`);
}

/**
 * JSON as tsconfig files allow it (and TypeScript reads package.json the same way): `//` comments to
 * the end of the line and `/* *\/` comments, outside strings, count as whitespace, and a `,` that
 * only whitespace and comments separate from the next `}` or `]` is dropped; the rest is
 * `JSON.parse`d. `undefined` when that fails or a block comment is not closed. No other leniency.
 */
export function parseJsonc(text: string): JsonValue | undefined {
  throw new Error(`SEAT: parseJsonc(${String(text.length)} chars) is sprint 87 part 1's`);
}

/**
 * The reason a workspace with no root package.json gives for `workspacePackages`: not a warning, a
 * workspace need not have one.
 */
export const NO_ROOT_PACKAGE_JSON = 'no package.json at the workspace root was read';

/**
 * Builds the TsProjectConfig of `texts` (every walked path `isTsProjectFile` accepts, mapped to
 * `decodeConfigText` of its bytes, `undefined` when unreadable), `rootPath` being the workspace root,
 * absolute. Pure. Directories as TsProjectConfig says (`''` the root); `dir(P)` is P without its last
 * segment. JOIN(D, R): D's segments then R's, split on `/`, `''` and `.` dropped, `..` popping one;
 * popping above the root is OUTSIDE. READ(P): `undefined` text, unknown `<P>: could not be read as
 * UTF-8 text`; `parseJsonc` undefined, unknown `<P>: not valid JSON`; not a JSON object (an array,
 * null, a primitive), unknown `<P>: not a JSON object`; else that object. Each map holds its entries
 * in `texts` order.
 *
 * packageJsons: per path P whose last segment is `package.json`, at `dir(P)`: READ(P)'s unknown, else
 * `{ kind: 'package' }` plus `name`, `types`, `typings`, `main` when strings, and `exports`,
 * `imports` as written when present (null included).
 *
 * workspacePackages (decision 214 (c); npm and bun `workspaces`), the first unknown found wins:
 * - no root `package.json` in `texts`: unknown NO_ROOT_PACKAGE_JSON; its entry unknown: that unknown;
 * - its `workspaces`: absent, no patterns; an array of strings, those; an object whose `packages` is
 *   absent, none; an array of strings, those; anything else, unknown `package.json: workspaces is
 *   neither a list of strings nor { packages }`;
 * - each pattern W: a leading `!` makes it a negation; then a leading `./` and a trailing `/` go.
 *   It is unknown `package.json: workspaces pattern <W> is not read` when it is then empty, starts
 *   with `/`, holds a `..` segment, or holds `{ } [ ] ( ) !` or a backslash;
 * - members: each other package.json path whose directory matches a pattern and no negation, by the
 *   walker's glob (`compileMatcher` of `/` + the pattern, the directory tested as a directory), in
 *   `texts` order. A member's unknown entry makes the map that unknown; a member with no `name` is
 *   passed over; a second member with a name already taken, unknown `two workspace packages are
 *   named <name>: <first directory>, <second directory>`;
 * - else each member's name -> its directory.
 *
 * tsconfigs (decision 214 (b)): per path P whose last segment is exactly `tsconfig.json`, at
 * `dir(P)`. CHAIN(F), given the files already on the way (F among them: unknown `<F>: extends
 * cycle`), the first unknown found wins, in this order:
 * 1. READ(F).
 * 2. `compilerOptions`: absent counts as `{}`; not a JSON object: unknown `<F>: compilerOptions is
 *    not an object`.
 * 3. `extends`: absent, none; a non-empty string, one; an array of non-empty strings, those in order;
 *    else unknown `<F>: extends is not a string or a list of strings`. Each E names file X:
 *    - relative (starts `./` or `../`): X = JOIN(dir(F), E); absolute (starts `/`): JOIN('', the rest)
 *      when E starts with `rootPath/`, else OUTSIDE; OUTSIDE: unknown `<F>: extends <E>, outside the
 *      workspace`;
 *    - any other E is a package N or N/S (N is E's first segment, or its first two when E starts
 *      with `@`): D is `workspacePackages`' directory for N, else (the map unknown, or no entry)
 *      unknown `<F>: extends <E>, a package the workspace does not hold`; D's package.json with
 *      `exports`: unknown `<F>: extends <E>, through exports, which the engine does not read`;
 *      with S, X = JOIN(D, S); without, X = JOIN(D, the package.json's `tsconfig` when a string, else
 *      `tsconfig.json`);
 *    - X is X itself when `texts` holds it, else X + `.json` when X does not end `.json` and `texts`
 *      holds that, else unknown `<F>: extends <E>, which the engine does not read`. Then CHAIN(X).
 * 4. Its own settings: `baseUrl` not a string, unknown `<F>: baseUrl is not a string`; holding
 *    `${configDir}`, unknown `<F>: baseUrl uses ${configDir}, which the engine does not read`; the
 *    directory JOIN(dir(F), it) (absolute: as for extends), OUTSIDE unknown `<F>: baseUrl lies outside
 *    the workspace`. `paths` not a JSON object, unknown `<F>: paths is not an object`; each pattern K
 *    in key order: holding two `*`, unknown `<F>: paths pattern <K> holds more than one *`; its value
 *    not a non-empty array of strings, unknown `<F>: paths <K> is not a non-empty list of strings`;
 *    each substitution V in order: holding `${configDir}`, unknown `<F>: paths <K> substitution <V>
 *    uses ${configDir}, which the engine does not read`; starting `/`, unknown `<F>: paths <K>
 *    substitution <V> is absolute, which the engine does not read`; holding two `*`, unknown `<F>:
 *    paths <K> substitution <V> holds more than one *`. Its paths' declaring directory is dir(F).
 *    `files` and `include`: kept when arrays.
 * 5. EFFECTIVE: the bases' effective settings in order, then F's own, each later `baseUrl`, `paths`
 *    (with its declaring directory), `files` and `include` replacing an earlier one whole.
 * The entry for P: CHAIN(P)'s unknown; else, when its EFFECTIVE settings govern no file (`include`
 * an empty array and `files` absent or empty, or `include` absent and `files` an empty array: a
 * solution-style config, whose references govern its files), unknown `<P>: governs no file (files
 * and include empty)`; else `{ kind: 'tsconfig' }` plus `baseUrl` when set and, when `paths` is set,
 * `paths: { base: baseUrl ?? the declaring directory, entries: its patterns in key order, each with
 * its substitutions as written }`.
 */
export function buildTsProject(
  texts: ReadonlyMap<WorkspacePath, string | undefined>,
  rootPath: string,
): TsProjectConfig {
  throw new Error(
    `SEAT: buildTsProject(${String(texts.size)} files under ${rootPath}) is sprint 87 part 1's`,
  );
}

/**
 * One warning per distinct reason, in this order: each unknown `packageJsons` entry, the
 * `workspacePackages` unknown unless it is NO_ROOT_PACKAGE_JSON, each unknown `tsconfigs` entry; a
 * reason already said is not said again. Each is `ts config: <reason>`.
 */
export function tsProjectWarnings(project: TsProjectConfig): readonly string[] {
  throw new Error(
    `SEAT: tsProjectWarnings(${String(project.tsconfigs.size)} tsconfigs) is sprint 87 part 1's`,
  );
}
