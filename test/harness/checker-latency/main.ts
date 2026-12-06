// SEAT (BMO-161 RED, controller decision 323): the `bun run harness:checker-latency` process. Not in
// `bun run check`: it measures for the owner on an idle machine, by hand.
//
// prepare --from <workspace> --to <dir>:
// - lists the workspace's files with `git --no-optional-locks -C <workspace> ls-files -co
//   --exclude-standard -z` (never a cd, never a write in <workspace>), copies each copyable() one to
//   <dir> (mtime kept), symlinks <dir>/.venv to <workspace>/.venv when that exists, and makes an empty
//   <dir>/.git directory;
// - indexes <dir> with A (memory store), and writes <dir>.rows.tsv (file, loc, calls, importers: the
//   fileRows) and <dir>.samples.json (sampleSaves, sampleCascade, sampleRenames with seed '161');
// - prints the copied and skipped counts, the bytes copied and the samples' sizes. Exit 0.
// run --pristine <dir> --config <c> --out <out> [...]:
// - for k in 1..runs: copies <dir> to <out>/run-<k>/ws (`cp -a`), runs runConfig with
//   <dir>.samples.json's samples, rounds 3, quietMs 2000, sampleEveryMs 200, writes
//   <out>/run-<k>.json, and for every configuration but auto-index the index's CALLS links
//   (callsLinks) as <out>/run-<k>.links.tsv; removes <out>/run-<k>/ws;
// - writes <out>/summary.json (summarize) and <out>/summary.md (renderSummary). Exit 0.
// The precision draw (links.ts draw over addedLinks of A's and B's dumps) is not run here: it is made
// once, after the runs, with a seed the report fixes before drawing (decision 323b).
// A usage error prints the error and USAGE, exit 2; a failed run prints its message, exit 1.
import { USAGE } from './args';

throw new Error(`SEAT: main\n${USAGE}`);
