// SEAT (U9.1.2, controller decision 541): the TypeScript checker's server, the process the
// `ts-checker` link (@cpg/resolve TsCheckerResolver) talks to. It runs as `node -e
// TS_CHECKER_SOURCE <typescript>`, so it ships inside whatever bundle holds the engine, as the
// Python validator's worker does (`python -c`). `tsCheckerServer` must stay SELF-CONTAINED: its
// source text is all the child process gets, so it may reference nothing outside its own body
// (only `require` and `process`, which `node -e` provides).
/**
 * Decision 541. `tsPath` is the `typescript` module's path (its package directory or its
 * `lib/typescript.js`); `require(tsPath)` failing exits with code 3 before reading anything.
 *
 * Transport: Language Server Protocol base framing (`Content-Length: <n>\r\n\r\n` then n UTF-8
 * bytes of JSON-RPC 2.0) on stdin and stdout; stdout carries nothing else.
 *
 * Requests:
 * - `initialize`: answered at once `{ capabilities: { textDocumentSync: 1, definitionProvider:
 *   true, typeDefinitionProvider: true } }`; the root is `params.rootUri`'s path. Right after the
 *   answer the server sends `$/progress` `{ token: 'cpg-ts-load', value: { kind: 'begin', title:
 *   'loading TypeScript projects' } }`.
 * - On the `initialized` notification, on a later turn of the event loop (so `begin` is written
 *   first): every `tsconfig.json` at or under the root, in no directory named `node_modules` and in
 *   no directory whose name starts with `.`, is a PROJECT: its compiler options, file names and
 *   project references as `ts.getParsedCommandLineOfConfigFile` reads them (one it cannot read is
 *   no project). Each project's LanguageService builds its Program once (`getProgram()`), with
 *   `useSourceOfProjectReferenceRedirect` true (tsserver's rule: a referenced project's sources,
 *   never its built declarations). Then `$/progress` `{ token: 'cpg-ts-load', value: { kind: 'end'
 *   } }`, sent whether or not a project failed.
 * - A file's project is the PROJECT whose `tsconfig.json` is nearest at or above the file's directory;
 *   with none, one INFERRED project (options `{ target: ES2022, module: ESNext,
 *   moduleResolution: Bundler, strict: true, allowJs: false }`). A file asked about that is not
 *   among its project's file names is added to them.
 * - `textDocument/definition` and `textDocument/typeDefinition` (`{ textDocument: { uri },
 *   position: { line, character } }`, 0-based UTF-16 offsets): the project's
 *   `getDefinitionAtPosition` or `getTypeDefinitionAtPosition` at that point of the file's text,
 *   answered as an array of LSP Locations (`{ uri: file URL of fileName, range: textSpan's start
 *   and end as { line, character } }`), in the order the service gives; `[]` when it gives none or
 *   the file is not in the program. For `definition` only: when any of its definitions has kind
 *   `class`, the ones with kind `constructor` are dropped (a `new X()` links the class, as ts-path
 *   does).
 * - `shutdown`: answered `null`. Any other request: error `-32601`. A request whose handler throws:
 *   error `-32603` with the thrown message.
 *
 * Notifications: `textDocument/didOpen` (`textDocument.text`) and `textDocument/didChange` (full
 * sync: the last `contentChanges` entry's `text`) set the file's text, which every project then
 * reads in place of the disk's and treats as a new version; `textDocument/didClose` drops it (the
 * disk's text again). `exit` ends the process with code 0. Any other notification is ignored.
 */
export function tsCheckerServer(_tsPath: string): void {
  // SEAT
}

/** The `-e` program: the server, called with the first argument after it. */
export const TS_CHECKER_SOURCE = `(${tsCheckerServer.toString()})(process.argv[1]);`;
