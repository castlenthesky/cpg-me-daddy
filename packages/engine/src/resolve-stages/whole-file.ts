// One file RESOLVED WHOLE (runResolvePass's step 4): the chain's answers, the module questions of its
// imports, and every query its links and its answers make, recorded for the watch's cascade.

import type { ExtractedFile } from '@cpg/extract';
import { errorMessage, isWorkspacePath, makeSymbolFqn, type WorkspacePath } from '@cpg/model';
import type { ChainResolver, ModuleQuestion, ResolveBatch } from '@cpg/resolve';
import type { FileReads, ReadRecorder } from '../cascade';

/** The pass's opened chain, and the recorder whose lookup its links read. */
export interface OpenedChain {
  readonly chain: ChainResolver;
  readonly recorder: ReadRecorder;
}

/** What came of one file: its batch, or the message of what threw; with every query it made by then. */
type WholeFile =
  | { readonly kind: 'resolved'; readonly batch: ResolveBatch; readonly reads: FileReads }
  | { readonly kind: 'failed'; readonly message: string; readonly reads: FileReads };

/** The module questions of `file`'s import sites, in `refSites` order (BMO-204). */
function siteQuestions(file: ExtractedFile): ModuleQuestion[] {
  const questions: ModuleQuestion[] = [];
  for (const site of file.refSites) {
    if (site.kind !== 'import') continue;
    const binding = site.importBinding;
    if (binding === undefined) continue;
    questions.push({
      id: site.id,
      nodeId: site.nodeId,
      module: binding.module,
      relativeDepth: binding.relativeDepth,
      ...(binding.imported !== undefined ? { imported: binding.imported } : {}),
    });
  }
  return questions;
}

/** The module questions of the IMPORT nodes no import site names (side-effect imports), in node order. */
function sitelessQuestions(file: ExtractedFile): ModuleQuestion[] {
  // Every Python import binds a name, so has a site.
  if (file.grammarId === 'python') return [];
  const namedByImportSite = new Set<string>();
  for (const site of file.refSites) {
    if (site.kind === 'import') namedByImportSite.add(site.nodeId);
  }
  const questions: ModuleQuestion[] = [];
  for (const node of file.nodes) {
    const text = node.properties['source_text'];
    if (
      node.label !== 'IMPORT' ||
      namedByImportSite.has(node.id) ||
      typeof text !== 'string' ||
      text === ''
    ) {
      continue;
    }
    questions.push({ id: node.id, nodeId: node.id, module: text, relativeDepth: 0 });
  }
  return questions;
}

/**
 * Asks for the modules `names`, which a type checker follows and no link is asked, for what the lookups read alone:
 * the watch follows that (C-WATCH INV-36), and the answers write nothing.
 */
async function readNames(
  chain: ChainResolver,
  path: WorkspacePath,
  names: readonly string[],
): Promise<void> {
  if (names.length === 0) return;
  // A stub finds what it imports as its module does.
  const reader = path.replace(/\.pyi$/, '.py');
  const isPython = reader.endsWith('.py');
  const questions = names.map((name) => {
    const module = isPython ? name.replace(/^\.+/, '') : name;
    return { id: name, nodeId: name, module, relativeDepth: name.length - module.length };
  });
  if (isWorkspacePath(reader)) await chain.loads(reader, questions);
}

/** What the modules `names` of the stub or declaration file `path` read, recorded as a file's reads are. */
export async function readDeclared(
  { chain, recorder }: OpenedChain,
  path: WorkspacePath,
  names: readonly string[],
): Promise<FileReads> {
  recorder.begin(path, new Set());
  await readNames(chain, path, names);
  return recorder.end();
}

/** Whether the pass asks its links anything about `file`: a ref site, or an import that names none. */
export function hasQuestions(file: ExtractedFile): boolean {
  return file.refSites.length > 0 || sitelessQuestions(file).length > 0;
}

/** A batch's `loads`: each IMPORT's files, over all of its questions, without repeats. */
function loadsOf(
  questions: readonly ModuleQuestion[],
  answer: ReadonlyMap<string, readonly WorkspacePath[]>,
): Record<string, WorkspacePath[]> {
  const loads: Record<string, WorkspacePath[]> = {};
  for (const q of questions) {
    const loaded = answer.get(q.id) ?? [];
    if (loaded.length === 0) continue;
    const union = loads[q.nodeId] ?? [];
    for (const f of loaded) if (!union.includes(f)) union.push(f);
    loads[q.nodeId] = union;
  }
  return loads;
}

/** Notes the queries applyResolutions makes of the answers of `batch`. */
function noteAnswers(recorder: ReadRecorder, batch: ResolveBatch): void {
  for (const answer of batch.resolutions) {
    if (answer.target !== undefined) {
      recorder.note({ method: 'hasSymbol', fqn: answer.target.fqn });
    } else if (answer.definition !== undefined) {
      recorder.note({
        method: 'symbolAt',
        path: answer.definition.filePath,
        row: answer.definition.position.row,
        column: answer.definition.position.column,
      });
    }
    for (const { fqn } of answer.candidates ?? []) recorder.note({ method: 'hasSymbol', fqn });
    if (answer.module !== undefined) {
      recorder.note({ method: 'isIndexed', path: answer.module });
    }
  }
}

/** Notes the queries applyResolutions makes of the `loads` of `batch`, the batch of `path`. */
function noteLoads(recorder: ReadRecorder, path: WorkspacePath, batch: ResolveBatch): void {
  for (const loadedFiles of Object.values(batch.loads ?? {})) {
    for (const p of loadedFiles) {
      if (p === path) continue;
      recorder.note({
        method: 'hasSymbol',
        fqn: makeSymbolFqn({ form: 'local', path: p, descriptors: [] }),
      });
    }
  }
}

/**
 * Resolves one file whole, recording what its links and its answers read. Never rejects: what throws
 * fails this file alone (loop 13 decision 562), and its recording ends with it.
 */
export async function resolveWhole(
  { chain, recorder }: OpenedChain,
  path: WorkspacePath,
  file: ExtractedFile,
): Promise<WholeFile> {
  recorder.begin(path, new Set(file.symbols.map((sym) => sym.fqn)));
  try {
    let batch = await chain.resolve(path, file.refSites);
    const questions = [...siteQuestions(file), ...sitelessQuestions(file)];
    if (questions.length > 0) {
      const answer = await chain.loads(path, questions);
      batch = { ...batch, loads: loadsOf(questions, answer) };
    }
    noteAnswers(recorder, batch);
    noteLoads(recorder, path, batch);
    await readNames(chain, path, file.moduleNames ?? []);
    return { kind: 'resolved', batch, reads: recorder.end() };
  } catch (error) {
    return { kind: 'failed', message: errorMessage(error), reads: recorder.end() };
  }
}
