// REAL (loop 13, decision 560): rule 5e's copies. Which objects a name read from an OBJECT may be found on,
// once calls have copied other objects onto it, and which of those calls copy.
//
// A call copies when it runs a COPY HELPER, and what it runs may be a function of the very object it copies
// onto (`u.extend(u, V)`). So the calls are judged from below: none is taken to copy until some function it
// may run, as far as the calls already found to copy tell, is a COPY HELPER; this is asked again until
// nothing changes. Each round asks each callee once, so it ends however the objects copy from each other.
import type { WorkspacePath } from '@cpg/model';
import type { LookupTypeMember, Resolution } from '../contract';
import { computedOf } from './members';

/** Where a name may be found: an OBJECT's own entries, or what a module exports. */
export type Holder =
  | { readonly owner: string; readonly entries: readonly LookupTypeMember[] }
  | { readonly file: WorkspacePath };

/** An object to look at: an OBJECT or a function by its SYMBOL, a module, or one the source does not tell. */
export type Source = { readonly owner: string } | { readonly file: WorkspacePath } | 'untold';

export interface CopyAsks {
  readonly entries: (owner: string, name: string) => readonly LookupTypeMember[];
  /** What a call of the words `by` in `file` runs. */
  readonly callee: (file: WorkspacePath, by: string) => Resolution;
  /** What `entry`, a `*` one, says is copied. */
  readonly sourceOf: (entry: LookupTypeMember) => Source;
  /** Whether the module exports `name` itself; if not, what its `module.exports` may be instead. */
  readonly exported: (file: WorkspacePath, name: string) => 'held' | readonly Source[];
}

/** The one question being answered, with what is being read for it. */
interface Question {
  /** `may`: what a callee may run, as far as is known. `sure`: all that it may run. */
  readonly kind: 'site' | 'may' | 'sure';
  /** The copy whose callee is asked for: that call ran before it had copied. */
  readonly without?: string;
  readonly reading: Set<string>;
}

const keyOf = (owner: string, entry: LookupTypeMember): string => JSON.stringify([owner, entry]);

/**
 * The copies the answers for one file ask about: a watch records the reads of that file alone.
 *
 * - (Loop 13, decision 560) An entry with `by` c counts when every function c may run
 *   is a COPY HELPER (`typeMembers(it, '=')` holds an entry); when only some are, a name it would bring
 *   refuses; when none is told to be one, a named entry refuses and an entry `*` says nothing. An entry `*`
 *   that counts adds what its source holds under N: the OBJECT `type` with what is copied onto that in
 *   turn, or the export N of the module `module`, else what its `module.exports` names (an OBJECT, a
 *   function, a module). A source that is neither, is not found, or has no N and no entry `*` `settled`
 *   to say so, refuses. A name before N is not read from a module, nor taken to be missing: a value no
 *   call can run may be there. Copies may lead back to O and c may be a function of O: c is judged from the copies
 *   already known to count, and an object already being read for the same names adds nothing. A site with
 *   `beforeCopies` reads no entry with `by` on the object it is read from.
 */
export class Copies {
  /** Each callee met, with whether some function it may run is a COPY HELPER. */
  private readonly callees = new Map<
    string,
    { readonly file: WorkspacePath; readonly by: string; mayCopy: boolean }
  >();
  /** Whether every function the call of a `by` entry may run is a COPY HELPER (`keyOf`). */
  private readonly sure = new Map<string, boolean>();
  private question: Question = { kind: 'site', reading: new Set() };

  constructor(private readonly asks: CopyAsks) {}

  /** `read()`, or undefined when the answer to `key` is being read already: it adds nothing to itself. */
  reading(key: string, read: () => readonly Resolution[]): readonly Resolution[] | undefined {
    const { kind, reading } = this.question;
    if (reading.has(key)) return undefined;
    reading.add(key);
    try {
      const answers = read();
      return kind === 'may' ? answers.filter(({ target }) => target !== undefined) : answers;
    } finally {
      reading.delete(key);
    }
  }

  /**
   * Where a read of `name` from `owner` may find it: on `owner`, or on what is copied onto that, in turn;
   * `untold` among them when the source does not tell. `isBefore`: no call has copied onto `owner` yet.
   * `isCall`: the name is called; else a name is read from it, and it may be a value no entry tells.
   */
  holdersOf(
    owner: string,
    name: string,
    { isStatic, isBefore, isCall }: Readonly<Record<'isStatic' | 'isBefore' | 'isCall', boolean>>,
  ): readonly (Holder | 'untold')[] {
    const holders: (Holder | 'untold')[] = [];
    /** Each object met, and whether the calls that bring it are sure to copy. */
    const met = new Map<string, { readonly source: Source; readonly isSure: boolean }>();
    const keyFor = (source: Source, isSure: boolean): string => JSON.stringify([source, isSure]);
    const add = (source: Source, isSure: boolean): void => {
      met.set(keyFor(source, isSure), { source, isSure });
    };
    const doubtful: Source[] = [];
    add({ owner }, true);
    // A Map gives what is added while it is read, each key once.
    for (const { source, isSure } of met.values()) {
      const hold = (holder: Holder | 'untold'): void => {
        if (isSure) holders.push(holder);
        else doubtful.push(source);
      };
      if (source === 'untold') {
        hold(source);
      } else if ('file' in source) {
        const found = isCall ? this.asks.exported(source.file, name) : (['untold'] as const);
        if (found === 'held') hold(source);
        else for (const one of found) add(one, isSure);
      } else {
        const has = (entry: LookupTypeMember): boolean =>
          entry.static === isStatic &&
          (entry.by === undefined || !isBefore) &&
          keyOf(source.owner, entry) !== this.question.without;
        const entries: LookupTypeMember[] = [];
        for (const entry of this.asks.entries(source.owner, name).filter(has)) {
          const { by, ...told } = entry;
          if (by === undefined || this.copies(source.owner, entry) === true) entries.push(told);
          else add('untold', isSure);
        }
        const all = this.asks.entries(source.owner, '*').filter(has);
        for (const entry of all) {
          const isCopied = entry.by !== undefined && this.copies(source.owner, entry);
          if (isCopied !== false) add(this.asks.sourceOf(entry), isSure && isCopied === true);
        }
        // A name read from it may have names of its own (`o.f.m = g`), whatever tells what it holds.
        if (entries.length > 0 || !isCall)
          hold({ owner: source.owner, entries: [...entries, ...computedOf(all)] });
        else if (!all.some((entry) => entry.settled === true)) add('untold', isSure);
      }
    }
    // What a call may have copied tells nothing, unless another is sure to have.
    if (doubtful.some((source) => !met.has(keyFor(source, true)))) holders.push('untold');
    return holders;
  }

  /** Whether the call that wrote `entry` on `owner` copies; undefined when the source does not tell. */
  private copies(owner: string, entry: LookupTypeMember): boolean | undefined {
    const { by = '', filePath } = entry;
    const mayCopy = this.mayCopy(filePath, by);
    if (!mayCopy || this.question.kind !== 'site') return mayCopy;
    const without = keyOf(owner, entry);
    let isSure = this.sure.get(without);
    if (isSure === undefined) {
      const functions = this.ask({ kind: 'sure', without }, filePath, by);
      isSure = functions.length > 0 && functions.every((fqn) => this.isHelper(fqn));
      this.sure.set(without, isSure);
    }
    return isSure ? true : undefined;
  }

  private mayCopy(file: WorkspacePath, by: string): boolean {
    const key = `${file}\n${by}`;
    const known = this.callees.get(key);
    if (known !== undefined) return known.mayCopy;
    const callee = { file, by, mayCopy: false };
    this.callees.set(key, callee);
    // The loop that is asking reads it next.
    if (this.question.kind === 'may') return false;
    for (let isNew = true; isNew;) {
      isNew = false;
      for (const one of this.callees.values()) {
        if (one.mayCopy) continue;
        one.mayCopy = this.ask({ kind: 'may' }, one.file, one.by).some((f) => this.isHelper(f));
        isNew ||= one.mayCopy;
      }
    }
    return callee.mayCopy;
  }

  /** The functions a call of `by` runs, as an answer to a question of its own. */
  private ask(
    question: Omit<Question, 'reading'>,
    file: WorkspacePath,
    by: string,
  ): readonly string[] {
    const before = this.question;
    this.question = { ...question, reading: new Set() };
    try {
      const { target, candidates = [] } = this.asks.callee(file, by);
      return target === undefined ? [] : [target, ...candidates].map(({ fqn }) => fqn);
    } finally {
      this.question = before;
    }
  }

  private isHelper(fqn: string): boolean {
    return this.asks.entries(fqn, '=').length > 0;
  }
}
