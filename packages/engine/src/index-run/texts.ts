// REAL (loop 15 decision 770, sprint 15G). What the walk read, kept until the resolve pass has ended, for the
// checkers: they answer from it, never from a disk that may have moved on.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type { IndexedFiles } from '@cpg/resolve';
import type { IndexRequest } from '../port';
import { declaredNamesOf, isDeclared, type DeclaredNames } from '../checker-answers';
import type { WalkResult } from '../walker/walker';

export interface WalkedTexts {
  /** The first text of a file is the one its facts are of, and stays. */
  readonly add: (filePath: WorkspacePath, bytes: Uint8Array) => void;
  /** A file that was read again, as another text, and has that one's hash now. */
  readonly replace: (filePath: WorkspacePath, bytes: Uint8Array) => void;
  /** Its folders and files, once it has ended. */
  readonly setWalk: (walk: Pick<WalkResult, 'files' | 'names'>) => void;
  /** As the links take it: rejects for a file the walk did not read, and once the texts are dropped. */
  readonly readText: (absolutePath: string) => Promise<string>;
  readonly indexed: () => IndexedFiles;
  /** The stubs and declaration files among them, with the modules each names (C-WATCH INV-36). */
  readonly declared: () => DeclaredNames;
  /** The hash of every file the walk read. */
  readonly revisions: () => ReadonlyMap<string, string>;
  /** The run is over: nothing is kept. */
  readonly drop: () => void;
}

const PYTHON = /\.pyi?$/;
const TYPESCRIPT = /\.(?:[mc]?[jt]s|[jt]sx|json)$/;

/** The texts that the checkers of this run may read; undefined when it has none. */
export function textsFor({ resolve, root }: IndexRequest['config']): WalkedTexts | undefined {
  const read = [
    ...(resolve?.python?.checker === 'fill' ? [PYTHON] : []),
    ...(resolve?.typescript?.checker === 'fill' ? [TYPESCRIPT] : []),
  ];
  if (read.length === 0) return undefined;
  const texts = new Map<string, Uint8Array>();
  const prefix = `${root.replace(/\/+$/, '')}/`;
  let directories: IndexedFiles['directories'] = {};
  let revisions: ReadonlyMap<string, string> = new Map();
  return {
    add(filePath, bytes) {
      if (!texts.has(filePath) && read.some((files) => files.test(filePath)))
        texts.set(filePath, bytes);
    },
    replace(filePath, bytes) {
      if (texts.has(filePath)) texts.set(filePath, bytes);
    },
    setWalk(walk) {
      revisions = new Map(walk.files.map((file) => [file.path, file.revision_id]));
      directories = Object.fromEntries(walk.names);
    },
    async readText(absolutePath) {
      const bytes = absolutePath.startsWith(prefix)
        ? texts.get(absolutePath.slice(prefix.length))
        : undefined;
      if (bytes === undefined) throw new Error(`the walk did not read ${absolutePath}`);
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
    },
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `add` takes no other key
    indexed: () => ({ directories, paths: [...texts.keys()] as WorkspacePath[] }),
    declared: () =>
      new Map(
        [...texts].flatMap(([path, bytes]) =>
          isWorkspacePath(path) && isDeclared(path) ? [[path, declaredNamesOf(path, bytes)]] : [],
        ),
      ),
    revisions: () => revisions,
    drop() {
      texts.clear();
      directories = {};
    },
  };
}
