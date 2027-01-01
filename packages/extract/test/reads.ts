// What an extraction costs, counted: the reads of the tree, and what is put into sets and maps. A test compares
// the count at one size with the count at twice that size, never seconds (loop 15, sprint 15I).
import { createHash } from 'node:crypto';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll } from 'vitest';
import { createExtractor } from '../src/extractor';

const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({ registry });
afterAll(() => service.dispose());

const LISTS = ['children', 'namedChildren'];
const COLUMNS = ['type', 'startIndex', 'endIndex', 'startPosition', 'endPosition'];

/**
 * Runs `work` with every read of a tree made of `root`'s kind of node counted: 1 for a property or a field,
 * and for a list its length when it is built, 1 when it is one given before. What goes into a Set or a
 * Map counts 1 for each, by `add` or `set` or by the constructor (ECMA-262 24.2.2.1 and 24.1.1.1 call them).
 */
function counted(root: object, work: () => void): number {
  let count = 0;
  const undo: (() => void)[] = [];
  const replace = (
    target: object,
    name: string,
    make: (was: PropertyDescriptor) => PropertyDescriptor,
  ) => {
    const was = Object.getOwnPropertyDescriptor(target, name);
    if (was === undefined) throw new Error(`a node has no ${name} of its own`);
    Object.defineProperty(target, name, { ...was, ...make(was) });
    undo.push(() => Object.defineProperty(target, name, was));
  };
  const counting = (cost: (answer: unknown) => number) => (was: PropertyDescriptor) => {
    // Its `this` is the node, set or map it is called on, as `apply` gives it.
    const inner: unknown = Reflect.get(was, was.get === undefined ? 'value' : 'get');
    if (typeof inner !== 'function') throw new Error('nothing to count');
    const outer = function read(this: unknown, ...given: unknown[]): unknown {
      const answer: unknown = Reflect.apply(inner, this, given);
      count += cost(answer);
      return answer;
    };
    return was.get === undefined ? { value: outer } : { get: outer };
  };
  const given = new WeakSet();
  const listCost = (answer: unknown): number => {
    if (!Array.isArray(answer) || given.has(answer)) return 1;
    given.add(answer);
    return 1 + answer.length;
  };
  const nodes: object = Object.getPrototypeOf(root);
  for (const name of LISTS) replace(nodes, name, counting(listCost));
  for (const name of [...COLUMNS, 'childForFieldName'])
    replace(
      nodes,
      name,
      counting(() => 1),
    );
  replace(
    Set.prototype,
    'add',
    counting(() => 1),
  );
  replace(
    Map.prototype,
    'set',
    counting(() => 1),
  );
  try {
    work();
  } finally {
    for (const put of undo) put();
  }
  return count;
}

/** Extracts `source` at `path` (its extension picks the grammar), with its functions' flow or not, in `run`. */
async function extracting<T>(
  source: string,
  path: string,
  cfg: boolean,
  run: (root: object, extract: () => void) => T,
): Promise<T> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  const { handle } = parsed;
  try {
    return run(handle.root, () => {
      const outcome = createExtractor().extract({
        path,
        grammarId: handle.language,
        root: handle.root,
        revision_id: createHash('sha256').update(source).digest('hex'),
        lineCount: source.split('\n').length,
        tiers: { cfg },
      });
      if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
      if (outcome.file.syntaxError !== undefined) throw new Error(`not a program: ${path}`);
    });
  } finally {
    handle.release();
  }
}

/** The count for extracting `source` at `path`. */
export const costOf = (source: string, path: string, cfg: boolean): Promise<number> =>
  extracting(source, path, cfg, counted);

/** Extracts `source` at `path`, uncounted: it throws when the file is not `ok`. */
export const extracted = (source: string, path: string): Promise<void> =>
  extracting(source, path, true, (_root, extract) => extract());
