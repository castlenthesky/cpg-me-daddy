// SEAT (BMO-166, sprint CI1; controller decision 331): how tools/prove-gates.mjs splits its cases over
// shards, and the proof that a split run ran every case exactly once. A shard is one job of a CI matrix
// (ci.yml's and mutation.yml's `gates`) or one local worker (`--jobs N`), each in a checkout of its own:
// cases plant files and edit configs, so no two may run in one checkout at once. Every shard writes a
// ledger of the cases it ran, and the ledgers of one run, checked together, are the proof
// (verifyLedgers). Nothing here runs a case or touches a file.

const seat = (what) => {
  throw new Error(`SEAT: ${what} (BMO-166)`);
};

/** The weight of a case that declares none: about one light case's seconds on a CI runner. */
export const DEFAULT_WEIGHT = 5;

/**
 * Reads a shard argument, `<index>/<total>`: two decimal integers, nothing else, with
 * 1 <= index <= total. Anything else throws an Error whose message quotes the text in double quotes.
 * @param {string} text
 * @returns {{ index: number, total: number }}
 */
export function parseShard(text) {
  return seat(`parseShard ${text}`);
}

/**
 * Splits `cases` into `total` shards, longest first: the cases are taken by `weight` (DEFAULT_WEIGHT
 * when absent), heaviest first, equal weights in their order in `cases`; each goes to the shard whose
 * weight so far is least, the lowest-numbered such shard on a tie. Every case lands in exactly one
 * shard; within a shard, cases keep their order in `cases`. The same cases and total always give the
 * same split. Returns `total` lists (element i - 1 is shard i); a shard with nothing to run is empty.
 * @template {{ name: string, weight?: number }} C
 * @param {C[]} cases
 * @param {number} total
 * @returns {C[][]}
 */
export function shardCases(cases, total) {
  return seat(`shardCases ${cases.length} ${total}`);
}

/**
 * One shard's record of a run: `shard` is its `<index>/<total>`, `selection` the cases the run chose
 * (`fast` with PROVE_GATES_SKIP_SLOW=1, `slow` with --only-slow, else `all`), and `cases` one entry
 * per case it ran, with the result word prove-gates printed (`ok`, `FAIL`, `ERROR`) and its seconds.
 * @typedef {{ name: string, status: string, seconds: number }} LedgerCase
 * @typedef {{ shard: string, selection: string, cases: LedgerCase[] }} Ledger
 */

/**
 * Checks the ledgers of one split run against the names of the cases the run had to run (`expected`)
 * under `selection`. Returns one line per problem, an empty list when the run is proven:
 * - with no ledgers, only `no ledgers`;
 * - when the ledgers name different shard totals, only
 *   `ledgers disagree on the shard count: <total>, <total>, ...` (each total once, in ledger order);
 * - otherwise, in this order:
 *   1. `ledger <i>/<k> ran selection <s>, not <selection>`, for each ledger of another selection, in
 *      ledger order;
 *   2. `shard <i>/<k> wrote no ledger` or `shard <i>/<k> wrote <n> ledgers`, for each shard 1..k that
 *      did not write exactly one, in shard order;
 *   3. for each name of `expected`, in that order: `case "<name>" ran in no shard`, or
 *      `case "<name>" ran <n> times (shards <i>/<k>, <i>/<k>, ...)` (one shard per run, in ledger
 *      order, then in its ledger's order),
 *      then `case "<name>" did not pass in shard <i>/<k>: <status>` for each of its entries whose
 *      status is not `ok`;
 *   4. `case "<name>" is not a case of this run`, once for each other name, in first-seen order.
 * A ledger whose `shard` parseShard refuses throws parseShard's error.
 * @param {string[]} expected
 * @param {Ledger[]} ledgers
 * @param {string} selection
 * @returns {string[]}
 */
export function verifyLedgers(expected, ledgers, selection) {
  return seat(`verifyLedgers ${expected.length} ${ledgers.length} ${selection}`);
}

/**
 * Runs shards 1..jobs, each in a checkout of its own. First it makes the checkouts one after another,
 * in shard order (git and bun install are never raced): `makeCheckout(i)` resolves to shard i's path.
 * Then it runs every shard whose checkout was made, all at once: `runShard(path, i, jobs)` resolves to
 * the shard's exit status. Each checkout is removed with `removeCheckout(path)` once its own shard
 * has ended, however it ended, and the pool resolves when every checkout it made is removed. Resolves
 * to the numbers of the failed shards, ascending: a shard fails when its checkout could not be made,
 * when runShard rejects or resolves to a status other than 0, or when its removal rejects.
 * @param {number} jobs
 * @param {{
 *   makeCheckout: (i: number) => Promise<string>,
 *   runShard: (path: string, i: number, jobs: number) => Promise<number>,
 *   removeCheckout: (path: string) => Promise<void>,
 * }} io
 * @returns {Promise<number[]>}
 */
export function runPool(jobs, io) {
  return Promise.resolve().then(() => seat(`runPool ${jobs} ${Object.keys(io).length}`));
}
