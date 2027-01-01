// One file RESOLVED WHOLE (runResolvePass's step 4): the chain's answers, the module questions of its
// imports, and every query its links and its answers make, recorded for the watch's cascade.

import type { ExtractedFile } from '@cpg/extract';
import { errorMessage, makeSymbolFqn, type WorkspacePath } from '@cpg/model';
import type { ChainResolver, ModuleQuestion, ResolveBatch } from '@cpg/resolve';
import type { FileReads, ReadRecorder } from '../cascade';

/** The pass's opened chain, and the recorder whose lookup its links read. */
export interface OpenedChain {
  readonly chain: ChainResolver;
  readonly recorder: ReadRecorder;
}

/** What came of one file: its batch, or the message of what threw; with every query it made by then. */
export type WholeFile =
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

/** Notes the queries applyResolutions makes of the answers of `batch`, but of those a later round may replace. */
function noteAnswers(recorder: ReadRecorder, batch: ResolveBatch): void {
  const again = new Set(batch.again);
  for (const answer of batch.resolutions) {
    if (again.has(answer.refId)) continue;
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

const ownFqns = (file: ExtractedFile): ReadonlySet<string> =>
  new Set(file.symbols.map((sym) => sym.fqn));

/**
 * Resolves one file whole, in the first round, recording what its links and its answers read. Never rejects: what throws
 * fails this file alone (loop 13 decision 562), and its recording ends with it.
 */
export async function resolveWhole(
  { chain, recorder }: OpenedChain,
  path: WorkspacePath,
  file: ExtractedFile,
): Promise<WholeFile> {
  recorder.begin(path, ownFqns(file));
  try {
    let batch = await chain.resolve(path, file.refSites);
    const questions = [...siteQuestions(file), ...sitelessQuestions(file)];
    if (questions.length > 0) {
      const answer = await chain.loads(path, questions);
      batch = { ...batch, loads: loadsOf(questions, answer) };
    }
    noteAnswers(recorder, batch);
    noteLoads(recorder, path, batch);
    return { kind: 'resolved', batch, reads: recorder.end() };
  } catch (error) {
    return { kind: 'failed', message: errorMessage(error), reads: recorder.end() };
  }
}

/** `first` with the answers of a later round: a link counts no site it asks for again, so the rest adds up. */
function joined({ again: _again, ...first }: ResolveBatch, later: ResolveBatch): ResolveBatch {
  const answers = new Map(later.resolutions.map((answer) => [answer.refId, answer]));
  const [was, is] = [first.diagnostics, later.diagnostics];
  return {
    ...first,
    resolutions: first.resolutions.map((answer) => answers.get(answer.refId) ?? answer),
    diagnostics: {
      ...was,
      backend: is.backend,
      degraded: was.degraded || is.degraded,
      elapsedMs: was.elapsedMs + is.elapsedMs,
      timedOutSites: was.timedOutSites + is.timedOutSites,
    },
    ...(later.again === undefined ? {} : { again: later.again }),
  };
}

/**
 * Asks the sites that `before` has in `again` once more (loop 15 decision 809). The recording goes on from what
 * the file has read, so it has the reads of every round. Never rejects, as `resolveWhole`.
 */
export async function resolveAgain(
  { chain, recorder }: OpenedChain,
  path: WorkspacePath,
  file: ExtractedFile,
  before: Extract<WholeFile, { readonly kind: 'resolved' }>,
): Promise<WholeFile> {
  const again = new Set(before.batch.again);
  recorder.begin(path, ownFqns(file), before.reads);
  try {
    const later = await chain.resolve(
      path,
      file.refSites.filter(({ id }) => again.has(id)),
    );
    noteAnswers(recorder, later);
    return { kind: 'resolved', batch: joined(before.batch, later), reads: recorder.end() };
  } catch (error) {
    return { kind: 'failed', message: errorMessage(error), reads: recorder.end() };
  }
}
