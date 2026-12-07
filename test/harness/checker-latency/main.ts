// REAL (BMO-161 RED, controller decision 323): the `bun run harness:checker-latency` process. Not in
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
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  createEngine,
  defaultResolvers,
  isFileSync,
  locateBasedpyright,
  nodeProcessHost,
} from '@cpg/engine';
import { BasedpyrightResolver } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import { readMachineLoad } from '../resolver/latency';
import { parseArgs, USAGE, type PrepareArgs, type RunArgs } from './args';
import { callsLinks } from './links';
import { parseChildren, parseStatus } from './procmem';
import { runConfig, labelOf, type MemorySample, type RunIo, type RunResult } from './run';
import { fileRows, sampleCascade, sampleRenames, sampleSaves, type FileRow } from './sample';
import { summarize, renderSummary } from './summary';
import { copyable } from './workspace';

const SEED = '161';

function readOr(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** Every descendant pid of `pid`, from /proc/<pid>/task/<tid>/children. */
function descendants(pid: number): number[] {
  const found: number[] = [];
  const queue = [pid];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    let tasks: string[] = [];
    try {
      tasks = readdirSync(`/proc/${String(next)}/task`);
    } catch {
      continue;
    }
    for (const tid of tasks) {
      const text = readOr(`/proc/${String(next)}/task/${tid}/children`);
      if (text === null) continue;
      for (const child of parseChildren(text)) {
        if (!found.includes(child)) {
          found.push(child);
          queue.push(child);
        }
      }
    }
  }
  return found;
}

function memory(): MemorySample {
  const self = parseStatus(readOr('/proc/self/status') ?? '');
  const sum = { rss: 0, hwm: 0 };
  for (const pid of descendants(process.pid)) {
    const s = parseStatus(readOr(`/proc/${String(pid)}/status`) ?? '');
    if (s === null) continue;
    sum.rss += s.rssKiB;
    sum.hwm += s.hwmKiB;
  }
  return {
    engineRssKiB: self?.rssKiB ?? 0,
    childrenRssKiB: sum.rss,
    engineHwmKiB: self?.hwmKiB ?? 0,
    childrenHwmKiB: sum.hwm,
  };
}

function serversLeft(): number {
  return descendants(process.pid).filter((pid) =>
    (readOr(`/proc/${String(pid)}/cmdline`) ?? '').includes('basedpyright'),
  ).length;
}

function makeChecker(): BasedpyrightResolver {
  const location = locateBasedpyright(process.env, isFileSync);
  if (location.kind === 'unavailable') {
    console.error(`checker-latency: ${location.reason}`);
    process.exit(1);
  }
  return new BasedpyrightResolver({
    host: nodeProcessHost(),
    command: [location.command, '--stdio'],
    readText: (p) => readFile(p, 'utf8'),
    realpath: (p) => realpath(p),
    budget: { perSiteMs: 250, perFileMs: 900, warmupMs: 4000 },
  });
}

const io: RunIo = {
  makeChecker,
  memory,
  machineLoad: () => readMachineLoad((p) => readFileSync(p, 'utf8')),
  serversLeft,
};

async function prepare(args: PrepareArgs): Promise<void> {
  const listed = spawnSync(
    'git',
    ['--no-optional-locks', '-C', args.from, 'ls-files', '-co', '--exclude-standard', '-z'],
    { encoding: 'buffer', maxBuffer: 1 << 28 },
  );
  if (listed.status !== 0) {
    throw new Error(`git ls-files failed in ${args.from}: ${listed.stderr.toString('utf8')}`);
  }
  const paths = listed.stdout
    .toString('utf8')
    .split('\0')
    .filter((p) => p !== '');
  let copied = 0;
  let skipped = 0;
  let bytes = 0;
  for (const path of paths) {
    const source = join(args.from, path);
    if (!copyable(path) || !existsSync(source) || !statSync(source).isFile()) {
      skipped += 1;
      continue;
    }
    const target = join(args.to, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    const st = statSync(source);
    utimesSync(target, st.atime, st.mtime);
    copied += 1;
    bytes += st.size;
  }
  if (existsSync(join(args.from, '.venv')))
    symlinkSync(join(args.from, '.venv'), join(args.to, '.venv'));
  mkdirSync(join(args.to, '.git'), { recursive: true });

  const memoryStore = createMemoryStore();
  const engine = createEngine(
    { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
    { memoryStore, createResolvers: defaultResolvers },
  );
  const target = { host: 'localhost', port: 0, graph: 'cpg161' }; // the memory store never dials it
  const write = await engine.connect(target, { readOnly: false });
  await engine.index(
    {
      config: { root: args.to, resolve: { python: { basedpyright: 'off' } } },
      session: write,
      resumeFrom: null,
    },
    () => {},
    new AbortController().signal,
  );
  const read = await engine.connect(target, { readOnly: true });
  const payload = await engine.inspect(read, { root: args.to });
  const rows = fileRows(payload, (file) => readOr(join(args.to, file)) ?? '');
  const samples = {
    saves: sampleSaves(rows, SEED),
    cascade: sampleCascade(rows, SEED),
    renames: sampleRenames(rows, SEED),
  };
  writeFileSync(
    `${args.to}.rows.tsv`,
    rows
      .map((r) => `${r.file}\t${String(r.loc)}\t${String(r.calls)}\t${String(r.importers)}`)
      .join('\n') + '\n',
  );
  writeFileSync(`${args.to}.samples.json`, JSON.stringify(samples, null, 2));
  console.log(`copied ${String(copied)} files, skipped ${String(skipped)}, ${String(bytes)} bytes`);
  console.log(
    `samples: ${String(samples.saves.length)} saves, ${String(samples.cascade.length)} cascade, ${String(samples.renames.length)} renames`,
  );
}

function isRowList(value: unknown): value is FileRow[] {
  return Array.isArray(value);
}

function readSamples(path: string): { saves: FileRow[]; cascade: FileRow[]; renames: FileRow[] } {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null) throw new Error(`${path}: not an object`);
  const saves: unknown = Reflect.get(parsed, 'saves');
  const cascade: unknown = Reflect.get(parsed, 'cascade');
  const renames: unknown = Reflect.get(parsed, 'renames');
  if (!isRowList(saves) || !isRowList(cascade) || !isRowList(renames)) {
    throw new Error(`${path}: saves, cascade and renames must be lists`);
  }
  return { saves, cascade, renames };
}

async function run(args: RunArgs): Promise<void> {
  const samples = readSamples(`${args.pristine}.samples.json`);
  mkdirSync(args.out, { recursive: true });
  const results: RunResult[] = [];
  for (let k = 1; k <= args.runs; k += 1) {
    const dir = join(args.out, `run-${String(k)}`);
    const ws = join(dir, 'ws');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const copy = spawnSync('cp', ['-a', args.pristine, ws]);
    if (copy.status !== 0) throw new Error(`cp -a failed: ${copy.stderr.toString('utf8')}`);
    let links = '';
    const result = await runConfig(
      {
        root: ws,
        config: args.config,
        run: k,
        samples,
        rounds: 3,
        quietMs: 2000,
        sampleEveryMs: 200,
        falkordbPort: args.falkordbPort,
        savesOnly: args.savesOnly,
        onIndexGraph: (graph) => {
          links = callsLinks(graph)
            .map(
              (l) =>
                `${l.call}\t${l.target}\t${l.status}\t${l.resolvedBy}\t${l.confidence === null ? '' : String(l.confidence)}`,
            )
            .join('\n');
        },
      },
      io,
    );
    results.push(result);
    writeFileSync(join(args.out, `run-${String(k)}.json`), JSON.stringify(result, null, 2));
    if (args.config !== 'auto-index') {
      writeFileSync(join(args.out, `run-${String(k)}.links.tsv`), `${links}\n`);
    }
    rmSync(dir, { recursive: true, force: true });
  }
  const rows = summarize(results);
  writeFileSync(join(args.out, 'summary.json'), JSON.stringify(rows, null, 2));
  writeFileSync(
    join(args.out, 'summary.md'),
    renderSummary(args.config, labelOf(args.config), rows),
  );
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if ('error' in args) {
    console.error(args.error);
    console.error(USAGE);
    return 2;
  }
  try {
    if (args.mode === 'prepare') await prepare(args);
    else await run(args);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

void main().then((code) => process.exit(code));
