// bench/joern-diff (sprint 15M, decisions 783 and 785): the benchmark's memory is the peak of the whole
// process tree, for cpg and for Joern alike, and older runs, which hold the largest single process only, say
// so. Vitest collects no test under bench/, so this file stands here. The planted programs hold amounts that
// the test chooses; an interpreter of Python adds about 10 MB each.

import { spawn, spawnSync } from 'node:child_process';
import { once as next } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const BENCH = join(REPO, 'bench/joern-diff');
let dir;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cpg-bench-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const run = (command, args) => {
  const { status, stdout, stderr } = spawnSync(command, args, { encoding: 'utf8' });
  return { status, stdout, stderr };
};
const write = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
};
const readCsv = (path) => {
  const [head, ...rows] = readFileSync(path, 'utf8').trim().split(/\r?\n/);
  const cols = head.split(',');
  return rows.map((row) => Object.fromEntries(row.split(',').map((cell, i) => [cols[i], cell])));
};

/** tree-mem.py's record of a command that held `peakMB`. */
const treeMem = (peakMB) => ({ peakMB, samples: 9, atPeak: [], countedByRss: [] });
const runJson = (at) => JSON.parse(readFileSync(join(at, 'run.json'), 'utf8'));
const memoryColumns = (row) => [
  row.cpgPeakTreeMB,
  row.cpgMaxRssMB,
  row.joernParsePeakTreeMB,
  row.joernParseMaxRssMB,
];
const dashColumns = (row) => [
  row.cpg_rss_mb,
  row.cpg_memory_counts,
  row.cpg_largest_process_mb,
  row.joern_rss_mb,
  row.joern_memory_counts,
  row.joern_largest_process_mb,
];

/** What GNU `time -v` writes. */
const GNU = (kb) =>
  [
    '\tUser time (seconds): 3.00',
    '\tSystem time (seconds): 1.00',
    '\tPercent of CPU this job got: 200%',
    '\tElapsed (wall clock) time (h:mm:ss or m:ss): 0:02.00',
    `\tMaximum resident set size (kbytes): ${kb}`,
    '\tExit status: 0',
    '',
  ].join('\n');
/** Runs a script that must work and say nothing on stderr. */
const must = (command, args) => {
  const { status, stderr } = run(command, args);
  if (status !== 0 || stderr !== '') throw new Error(`${args[0]}: exit ${status}: ${stderr}`);
};

/** Runs a command under tree-mem.py; its record and what the command gave. */
const sampleOf = (...command) => {
  const out = join(dir, 'mem.json');
  const given = run('python3', ['-I', join(BENCH, 'tree-mem.py'), out, ...command]);
  return { ...given, mem: JSON.parse(readFileSync(out, 'utf8')) };
};
/** The same for a program in Python. */
const sample = (program) => sampleOf('python3', '-I', '-c', program);
/** Python that takes all of `file` into memory, as the pages of the file itself. */
const mapped = (file) =>
  `import mmap, os, sys, time; f = open(${JSON.stringify(file)}, 'rb'); m = mmap.mmap(f.fileno(), 0, prot=mmap.PROT_READ); sum(m[i] for i in range(0, len(m), 4096))`;
/** Starts programs beside the tool, and waits until each has said that it is ready. */
const beside = async (count, ...command) => {
  const children = Array.from({ length: count }, () => spawn(command[0], command.slice(1)));
  await Promise.all(children.map((child) => next(child.stdout, 'data')));
  return children;
};
/** Python that holds `mb` MB for a second. */
const hold = (mb) => `import time; held = b'x' * (${mb} << 20); time.sleep(1)`;
const start = (program) =>
  `subprocess.run([sys.executable, '-I', '-c', ${JSON.stringify(program)}])`;

// /proc is Linux's, and so is the machine the benchmark runs on.
describe.skipIf(process.platform !== 'linux')(
  'tree-mem.py: the peak of the whole process tree',
  () => {
    const INTERPRETERS_MB = 48;
    it('adds a child to its parent: 64 MB and 192 MB at once are 256 MB', () => {
      const { mem, status } = sample(
        `import subprocess, sys; held = b'x' * (64 << 20); ${start(hold(192))}`,
      );
      expect(status).toBe(0);
      expect(mem.peakMB).toBeGreaterThanOrEqual(256);
      expect(mem.peakMB).toBeLessThan(256 + INTERPRETERS_MB);
      // Who held it, the largest first.
      expect(mem.atPeak).toHaveLength(2);
      expect(mem.atPeak[0].mb).toBeGreaterThanOrEqual(192);
      expect(mem.atPeak[1].mb).toBeGreaterThanOrEqual(64);
      expect(mem.atPeak[1].mb).toBeLessThan(192);
      expect(mem.atPeak[0].command).toMatch(/^python3/);
      expect(mem.countedByRss).toEqual([]);
    });

    it('is the most at one moment: two children of 128 MB, one after the other, are 128 MB', () => {
      const { mem } = sample(`import subprocess, sys; ${start(hold(128))}; ${start(hold(128))}`);
      expect(mem.peakMB).toBeGreaterThanOrEqual(128);
      expect(mem.peakMB).toBeLessThan(128 + INTERPRETERS_MB);
    });

    it('keeps a process whose parent has ended', () => {
      const middle = `import subprocess, sys; subprocess.Popen([sys.executable, '-I', '-c', ${JSON.stringify(hold(192))}])`;
      const { mem } = sample(`import subprocess, sys, time; ${start(middle)}; time.sleep(1.2)`);
      expect(mem.peakMB).toBeGreaterThanOrEqual(192);
    });

    it('counts pages that processes share once: 192 MB and two forks of it are 192 MB', () => {
      const { mem } = sample(
        `import os, time; held = b'x' * (192 << 20); a = os.fork(); b = os.fork() if a else 1; time.sleep(1)`,
      );
      expect(mem.peakMB).toBeGreaterThanOrEqual(192);
      expect(mem.peakMB).toBeLessThan(192 + INTERPRETERS_MB);
    });

    describe('a file of 128 MB that a program outside the tool has in memory too', () => {
      let file;
      let outsiders;
      beforeAll(async () => {
        file = join(dir, 'mapped');
        writeFileSync(file, Buffer.alloc(128 << 20, 1));
        const ready = `${mapped(file)}; print('ready', flush=True); time.sleep(60)`;
        outsiders = await beside(3, 'python3', '-I', '-c', ready);
      });
      afterAll(() => {
        for (const child of outsiders) child.kill();
      });

      it('counts in full for the tool', () => {
        const { mem } = sample(`${mapped(file)}; time.sleep(1)`);
        expect(mem.peakMB).toBeGreaterThanOrEqual(128);
        expect(mem.peakMB).toBeLessThan(128 + INTERPRETERS_MB);
      });

      it('counts once for two processes of the tool', () => {
        const { mem } = sample(
          `import subprocess, sys; a = [subprocess.Popen([sys.executable, '-I', '-c', ${JSON.stringify(`${mapped(file)}; time.sleep(1)`)}]) for _ in range(2)]; [p.wait() for p in a]`,
        );
        expect(mem.peakMB).toBeGreaterThanOrEqual(128);
        expect(mem.peakMB).toBeLessThan(128 + INTERPRETERS_MB);
      });
    });

    it('gives an idle node what the kernel says it holds, with other nodes beside it', async () => {
      const others = await beside(
        4,
        process.execPath,
        '-e',
        `console.log('ready'); setTimeout(() => {}, 60_000)`,
      );
      // ru_maxrss: the kernel's own count for this one process, in KB.
      const { mem, stdout } = sampleOf(
        process.execPath,
        '-e',
        'setTimeout(() => console.log(process.resourceUsage().maxRSS), 1500)',
      );
      for (const child of others) child.kill();
      const kernelMB = Number(stdout) / 1024;
      expect(kernelMB).toBeGreaterThan(20);
      expect(mem.peakMB).toBeGreaterThan(kernelMB * 0.95);
      // Nor above it. The kernel keeps this count roughly, per processor: for an idle node of 41,564 KB by its
      // pages (smaps) it said 41,220.
      expect(mem.peakMB).toBeLessThan(kernelMB * 1.05);
    });

    it('counts a shared page again once a process has its own copy: a fork that overwrites 128 MB', () => {
      // The sum of RSS is 256 MB before and after; only what is shared changes, and that is read less often.
      const { mem } = sample(
        `import os, time; held = bytearray(b'x') * (128 << 20)\nif os.fork() == 0:\n  time.sleep(0.5)\n  for i in range(0, len(held), 4096): held[i] = 1\ntime.sleep(3.5)`,
      );
      expect(mem.peakMB).toBeGreaterThanOrEqual(256);
      expect(mem.peakMB).toBeLessThan(256 + INTERPRETERS_MB);
      expect(mem.atPeakS).toBeGreaterThanOrEqual(0.5);
    }, 20_000);

    it('takes RSS where PSS may not be read, and names the process', () => {
      // PR_SET_DUMPABLE 0: smaps_rollup is root's then, statm is not.
      const { mem } = sample(`import ctypes; ctypes.CDLL(None).prctl(4, 0); ${hold(128)}`);
      expect(mem.peakMB).toBeGreaterThanOrEqual(128);
      expect(mem.countedByRss).toEqual([expect.stringMatching(/^python3/)]);
    });

    it('samples at most 0.25 s apart, and says what the longest gap was', () => {
      const { mem } = sample(hold(16));
      expect(mem.everyS).toBeLessThanOrEqual(0.25);
      expect(mem.samples).toBeGreaterThanOrEqual(4);
      expect(mem.longestGapS).toBeGreaterThan(0);
    });

    it("passes on the command's output and its exit status, a signal's too", () => {
      const failed = sample(`import sys; print('said'); sys.exit(7)`);
      expect([failed.status, failed.stdout]).toEqual([7, 'said\n']);
      expect(sample('import os; os.kill(os.getpid(), 9)').status).toBe(137);
    });

    it('leaves no record of an earlier run when the command cannot be started', () => {
      const out = join(dir, 'stale.json');
      write(out, { peakMB: 1 });
      const { status, stderr } = run('python3', [
        '-I',
        join(BENCH, 'tree-mem.py'),
        out,
        join(dir, 'no-such-command'),
      ]);
      expect(status).toBe(127);
      expect(stderr).toContain('no-such-command');
      expect(() => readFileSync(out)).toThrow('ENOENT');
    });
  },
);

describe('the memory figure, from a run to the page', () => {
  let runDir;
  let projects;
  beforeAll(() => {
    // `new` was run with the sampler; `reused` too, but its Joern files are an earlier run's.
    runDir = join(dir, 'runs/2027-01-02');
    for (const name of ['new', 'reused']) {
      const at = join(runDir, name);
      for (const step of ['cpg', 'joern-parse', 'joern-export'])
        write(join(at, `${step}.time`), GNU(1024 * 100));
      write(join(at, 'cpg.mem.json'), treeMem(300));
      if (name === 'new') {
        write(join(at, 'joern-parse.mem.json'), treeMem(700));
        write(join(at, 'joern-export.mem.json'), treeMem(500));
      }
      must('node', [
        join(BENCH, 'manifest.mjs'),
        at,
        name,
        REPO,
        'pythonsrc',
        REPO,
        join(dir, 'no-joern'),
        '0',
        '0',
        '0',
        '0',
        '12g',
      ]);
      write(join(at, 'cmp-summary.json'), {
        files: { cpg: 1, joern: 1, both: 1 },
        methods: {
          cpg: 1,
          joernReal: 1,
          matched: 1,
          params: { equal: 1, joernPlusReceiver: 0, other: 0 },
        },
        types: { cpg: 0, joern: 0, matched: 0, joernOnly: 0 },
        calls: { cpg: 1, joern: 1, matched: 1, buckets: { agree: 1 } },
        inheritance: {},
      });
      write(join(at, 'samples/index.json'), { buckets: { agree: { population: 1, sampled: 1 } } });
      write(join(at, 'samples/agree.jsonl'), '{"id":"agree-01","bucket":"agree"}\n');
      write(
        join(at, 'graded/agree.jsonl'),
        '{"id":"agree-01","truth":"workspace:a.py:1","cpg":"correct","joern":"correct","pattern":"p","evidence":"e"}\n',
      );
    }
    write(
      join(runDir, 'corpus.tsv'),
      'new\tnew\t.\tpythonsrc\twhy\nreused\treused\t.\tpythonsrc\twhy\n',
    );
    must('node', [join(BENCH, 'aggregate.mjs'), runDir]);
    write(join(runDir, '_report/audit.json'), {
      overall: { winner: { n: 1, agree: 1, rate: 1, kappa: 1 } },
    });
    projects = readCsv(join(runDir, '_report/projects.csv'));
  });

  it('manifest.mjs records the tree beside GNU time, whose figure keeps its name', () => {
    const { cpg, joern } = runJson(join(runDir, 'new'));
    expect([cpg.mem.peakMB, cpg.time.maxRssMB]).toEqual([300, 100]);
    expect([joern.parse.mem.peakMB, joern.parse.time.maxRssMB]).toEqual([700, 100]);
    expect([joern.export.mem.peakMB, joern.export.time.maxRssMB]).toEqual([500, 100]);
    expect(runJson(join(runDir, 'reused')).joern.parse.mem).toBeNull();
  });

  it('aggregate.mjs has a column for each, empty where the tree was not measured', () => {
    expect(projects.map(memoryColumns)).toEqual([
      ['300', '100', '700', '100'],
      ['300', '100', '', '100'],
    ]);
  });

  it('report.mjs shows the tree, and marks a figure that is one process', () => {
    const docs = join(dir, 'evals');
    write(join(docs, 'LEARNINGS.md'), '');
    must('node', [join(BENCH, 'report.mjs'), runDir, docs]);
    const page = (name) => readFileSync(join(docs, name, '2027-01-02/README.md'), 'utf8');
    expect(page('new')).toContain(
      '|  | wall | CPU | peak memory, all processes | largest process |',
    );
    expect(page('new')).toContain('| cpg analyze | 2.0 s | 4.0 s | 300 MB | 100 MB |');
    expect(page('new')).toContain('| Joern parse | 2.0 s | 4.0 s | 700 MB | 100 MB |');
    expect(page('new')).toContain('| Joern export | 2.0 s | 4.0 s | 500 MB | 100 MB |');
    expect(page('reused')).toContain('| Joern parse | 2.0 s | 4.0 s | not measured | 100 MB |');
    const tables = readFileSync(join(docs, 'corpus/2027-01-02/tables.md'), 'utf8');
    expect(tables).toContain('| new | pythonsrc | 1 | 2.0 s | 300 MB | 2.0 s | 4.0 s | 700 MB |');
    expect(tables).toContain(
      '| reused | pythonsrc | 1 | 2.0 s | 300 MB | 2.0 s | 4.0 s | 100 MB (largest process) |',
    );
  });

  it('report.mjs says where figures that were measured apart come from, with their range', () => {
    const copy = join(dir, 'measured/2027-01-02');
    cpSync(runDir, copy, { recursive: true });
    const doc = runJson(join(copy, 'new'));
    const rounds = [
      [30, 330],
      [10, 110],
      [20, 220],
    ].map(([wallS, peakMB], i) => ({
      round: `cpg-r${i + 1}`,
      at: '2027-01-03T10:00:00.000Z',
      wallS,
      peakMB,
    }));
    doc.cpg.measured = { apart: 'measured apart from the graded run', cpgCommit: 'c1', rounds };
    write(join(copy, 'new/run.json'), doc);
    const docs = join(dir, 'evals-measured');
    write(join(docs, 'LEARNINGS.md'), '');
    must('node', [join(BENCH, 'report.mjs'), copy, docs]);
    const page = (name) => readFileSync(join(docs, name, '2027-01-02/README.md'), 'utf8');
    expect(page('new')).toContain(
      'cpg analyze: the median of 3 rounds of 2027-01-03, measured apart from the graded run (cpg `c1`). Wall 10.0 to 30.0 s, all processes 110 to 330 MB.',
    );
    expect(page('reused')).not.toContain('measured apart');
  });

  it('dashboard-data.py gives the page the tree, and every row says which figure it has', () => {
    const out = join(dir, 'dash');
    // As the runs before this sprint left them: no word on what the figure counts.
    write(join(out, 'projects.csv'), 'run,project,cpg_rss_mb,joern_rss_mb\n2026-12-31,old,90,80\n');
    write(join(out, 'runs.csv'), 'run,cpg_peak_rss_mb,joern_peak_rss_mb\n2026-12-31,90,80\n');
    const gaps = join(dir, 'gaps.csv');
    write(gaps, 'gap,metric\n');
    must('python3', ['-I', join(BENCH, 'dashboard-data.py'), runDir, out, gaps]);
    expect(
      readCsv(join(out, 'projects.csv')).map((row) => [row.project, ...dashColumns(row)]),
    ).toEqual([
      ['old', '90', 'largest process', '90', '80', 'largest process', '80'],
      ['new', '300.0', 'all processes', '100.0', '700.0', 'all processes', '100.0'],
      ['reused', '300.0', 'all processes', '100.0', '100.0', 'largest process', '100.0'],
    ]);
    const runs = readCsv(join(out, 'runs.csv')).map((row) => [
      row.cpg_peak_rss_mb,
      row.cpg_memory_counts,
      row.joern_peak_rss_mb,
      row.joern_memory_counts,
    ]);
    expect(runs).toEqual([
      ['90', 'largest process', '80', 'largest process'],
      ['300.0', 'all processes', '700.0', 'mixed'],
    ]);
  });

  it('shows the larger figure when the sampled sum is below the largest process, and keeps both', () => {
    // Decision of controller point C5: a sample can miss a short peak and the kernel does not, so each is a
    // lower bound. Joern's sum (700) stays above its largest process (100).
    const copy = join(dir, 'missed/2027-01-02');
    cpSync(runDir, copy, { recursive: true });
    const doc = runJson(join(copy, 'new'));
    doc.cpg.mem.peakMB = 90;
    write(join(copy, 'new/run.json'), doc);
    must('node', [join(BENCH, 'aggregate.mjs'), copy]);
    const docs = join(dir, 'evals-missed');
    write(join(docs, 'LEARNINGS.md'), '');
    must('node', [join(BENCH, 'report.mjs'), copy, docs]);
    const out = join(dir, 'dash-missed');
    const gaps = join(dir, 'gaps.csv');
    write(gaps, 'gap,metric\n');
    mkdirSync(out);
    must('python3', ['-I', join(BENCH, 'dashboard-data.py'), copy, out, gaps]);

    const row = readCsv(join(out, 'projects.csv')).find(({ project }) => project === 'new');
    expect(dashColumns(row)).toEqual([
      '100.0',
      'all processes',
      '100.0',
      '700.0',
      'all processes',
      '100.0',
    ]);
    expect([row.cpg_all_processes_mb, row.joern_all_processes_mb]).toEqual(['90.0', '700.0']);
    const rule =
      'The sum over all processes counts a page that several of them share once. It is sampled every 0.2 s and can miss a short peak; the figure of the largest process comes from the kernel and misses none. Both are lower bounds, so the larger one counts.';
    const tables = readFileSync(join(docs, 'corpus/2027-01-02/tables.md'), 'utf8');
    expect(tables).toContain('| new | pythonsrc | 1 | 2.0 s | 100 MB | 2.0 s | 4.0 s | 700 MB |');
    expect(tables).toContain(rule);
    const page = readFileSync(join(docs, 'new/2027-01-02/README.md'), 'utf8');
    expect(page).toContain('| cpg analyze | 2.0 s | 4.0 s | 90 MB | 100 MB |');
    expect(page).toContain(rule);
  });

  it('dashboard-data.py leaves the sum empty where it was not measured', () => {
    const out = join(dir, 'dash-empty');
    const gaps = join(dir, 'gaps.csv');
    write(gaps, 'gap,metric\n');
    mkdirSync(out);
    must('python3', ['-I', join(BENCH, 'dashboard-data.py'), runDir, out, gaps]);
    const row = readCsv(join(out, 'projects.csv')).find(({ project }) => project === 'reused');
    expect([row.cpg_all_processes_mb, row.joern_all_processes_mb]).toEqual(['300.0', '']);
  });
});

// `x.m!()` is a call of m. Joern names it by its text, `x.m!`; cpg names it `m` (decision 782).
const rangeOf = (line) => `${line}:0-${line}:9`;
const cpgCall = (line, name) => ({
  id: `file:a.ts:CALL:${line}`,
  type: 'CALL',
  name,
  data: { file: 'a.ts', range: rangeOf(line), callee_name: name },
});
const joernCall = (line, name) => ({
  name,
  code: `${name}()`,
  file: 'a.ts',
  line,
  col: 1,
  callees: [],
});
const lines = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join('');
const compared = (pairs) => {
  const at = mkdtempSync(join(dir, 'compare-'));
  const module = { id: 'file:a.ts', type: 'MODULE', name: 'a.ts', data: { file: 'a.ts' } };
  write(
    join(at, 'cpg-nodes.jsonl'),
    lines([module, ...pairs.map(([cpg], i) => cpgCall(i + 1, cpg))]),
  );
  write(join(at, 'cpg-edges.jsonl'), '');
  write(join(at, 'joern-files.jsonl'), lines([{ name: 'a.ts' }]));
  write(join(at, 'joern-calls.jsonl'), lines(pairs.map(([, joern], i) => joernCall(i + 1, joern))));
  must('node', [join(BENCH, 'compare.mjs'), at, at]);
  const { calls } = JSON.parse(readFileSync(join(at, 'cmp-summary.json'), 'utf8'));
  const rows = readFileSync(join(at, 'cmp-calls.jsonl'), 'utf8').split('\n').filter(Boolean);
  return { matched: calls.matched, left: rows.map((row) => JSON.parse(row).name) };
};

describe('compare.mjs: a call through a non-null assertion', () => {
  it.each([
    ['a member', 'm', 'x.m!'],
    ['a member of a member', 'search', 'this.provider.search!'],
    ['a member behind another assertion', 'm', 'x!.m!'],
    ['a private member', '#m', 'this.#m!'],
    ['a bare name', 'resolve', 'resolve!'],
    ['no assertion', 'm', 'm'],
  ])('%s is paired', (_what, cpg, joern) => {
    expect(compared([[cpg, joern]])).toEqual({ matched: 1, left: [] });
  });

  it.each([
    ['the result of a call: `waiters.shift()!()` is no call of shift', 'shift', 'waiters.shift()!'],
    ['an element: `releases[0]!()` has no name', 'releases', 'releases[0]!'],
    ['an element by a text with a point', 'b', 'x["a.b"]!'],
  ])('%s is not', (_what, cpg, joern) => {
    expect(compared([[cpg, joern]])).toEqual({ matched: 0, left: [cpg, joern] });
  });

  it('another member is not, and the row that is left names the member', () => {
    expect(compared([['n', 'x.m!']])).toEqual({ matched: 0, left: ['n', 'm'] });
  });
});

// Controller point C2.7: a run that is graded already gets time and memory measured again, by script. The
// figures are made up here; each median is worked out by hand.
/** A run.json with the parts that apply-measure.mjs reads; `step` is one tool's time and memory. */
const runOf = (name, { cpg = {}, parse = {}, export_ = {}, commit = 'p1', ...rest } = {}) => ({
  name,
  commit,
  language: 'pythonsrc',
  cpg: { commit: 'c1', dirty: false, node: 'v24', exit: 0, time: null, mem: null, ...cpg },
  joern: {
    version: 'joern 4',
    xmx: '12g',
    parse: { exit: 0, time: null, mem: null, ...parse },
    export: { exit: 0, time: null, mem: null, ...export_ },
  },
  finishedAt: '2027-01-02T10:00:00.000Z',
  ...rest,
});
const measuredStep = (wallS, cpuS, maxRssMB, peakMB) => ({
  exit: 0,
  time: { wallS, cpuS, maxRssMB, exit: 0, cpuPercent: '100%' },
  mem: {
    peakMB,
    atPeak: [{ command: `node ${peakMB}`, mb: peakMB }],
    samples: 5,
    countedByRss: [],
  },
});
const NOT_RUN = { exit: -1 };
const FIRST = { wallS: 9, cpuS: 99, maxRssMB: 900, exit: 0, cpuPercent: '1%' };
const ROW = 'why\t--ignore x';
const corpusOf = (names, row = ROW) =>
  names.map((n) => `${n}\t${n}\t.\tpythonsrc\t${row}\n`).join('');

const apply = ({ measure, target }) =>
  run('node', [join(BENCH, 'apply-measure.mjs'), measure, target]);
const both = (target) =>
  ['a', 'b'].map((name) => readFileSync(join(target, name, 'run.json'), 'utf8'));
const figuresOf = ({ time, mem }) => [time.wallS, time.cpuS, time.maxRssMB, mem.peakMB];

describe('apply-measure.mjs: time and memory measured apart, put into a run', () => {
  /** A run of `a` and `b`, and three rounds of each tool; `b` has no new Joern figure. */
  const planted = (change = {}) => {
    const at = mkdtempSync(join(dir, 'apply-'));
    const target = join(at, 'run');
    const measure = join(at, 'measure');
    for (const name of ['a', 'b'])
      write(
        join(target, name, 'run.json'),
        runOf(name, { cpg: { time: FIRST }, parse: { time: FIRST }, export_: { time: FIRST } }),
      );
    write(join(target, 'corpus.tsv'), corpusOf(['a', 'b']));
    const rounds = [
      [1, 30, 3, 300, 330],
      [2, 10, 1, 100, 110],
      [3, 20, 2, 200, 220],
    ];
    for (const [round, ...figures] of rounds) {
      for (const name of ['a', 'b'])
        write(
          join(measure, `cpg-r${round}`, name, 'run.json'),
          runOf(name, {
            cpg: measuredStep(...figures),
            parse: NOT_RUN,
            export_: NOT_RUN,
            ...change.cpg,
          }),
        );
      write(join(measure, `cpg-r${round}`, 'corpus.tsv'), corpusOf(['a', 'b'], change.row));
      write(
        join(measure, `joern-r${round}`, 'a', 'run.json'),
        runOf('a', {
          cpg: NOT_RUN,
          parse: measuredStep(...figures.map((x) => x * 2)),
          export_: measuredStep(...figures.map((x) => x * 3)),
          ...change.joern,
        }),
      );
      write(join(measure, `joern-r${round}`, 'corpus.tsv'), corpusOf(['a', 'b']));
    }
    return { target, measure };
  };

  it('puts the median of the rounds where the figures are read, for each step', () => {
    const at = planted();
    expect(apply(at)).toMatchObject({ status: 0, stderr: '' });
    const { cpg, joern } = runJson(join(at.target, 'a'));
    expect(figuresOf(cpg)).toEqual([20, 2, 200, 220]);
    expect(figuresOf(joern.parse)).toEqual([40, 4, 400, 440]);
    expect(figuresOf(joern.export)).toEqual([60, 6, 600, 660]);
    // Who held it, of the round that has the median.
    expect(cpg.mem.atPeak).toEqual([{ command: 'node 220', mb: 220 }]);
  });

  it("keeps the graded run's own figures under their own name, also when it is run twice", () => {
    const at = planted();
    apply(at);
    const once = both(at.target);
    expect(apply(at).status).toBe(0);
    expect(both(at.target)).toEqual(once);
    const { cpg, joern } = JSON.parse(once[0]);
    expect([cpg.gradedRun, joern.parse.gradedRun, joern.export.gradedRun]).toEqual([
      { time: FIRST, mem: null },
      { time: FIRST, mem: null },
      { time: FIRST, mem: null },
    ]);
  });

  it('records each round, when it was, which cpg, and that it was apart from the graded run', () => {
    const at = planted();
    apply(at);
    const { cpg } = runJson(join(at.target, 'a'));
    expect(cpg.measured).toEqual({
      apart: 'measured apart from the graded run',
      from: at.measure,
      cpgCommit: 'c1',
      rounds: [
        {
          round: 'cpg-r1',
          at: '2027-01-02T10:00:00.000Z',
          wallS: 30,
          cpuS: 3,
          maxRssMB: 300,
          peakMB: 330,
        },
        {
          round: 'cpg-r2',
          at: '2027-01-02T10:00:00.000Z',
          wallS: 10,
          cpuS: 1,
          maxRssMB: 100,
          peakMB: 110,
        },
        {
          round: 'cpg-r3',
          at: '2027-01-02T10:00:00.000Z',
          wallS: 20,
          cpuS: 2,
          maxRssMB: 200,
          peakMB: 220,
        },
      ],
    });
  });

  it('leaves a tool that was not measured again as it is, and says so', () => {
    const at = planted();
    const { stdout } = apply(at);
    const { cpg, joern } = runJson(join(at.target, 'b'));
    expect(cpg.time.wallS).toBe(20);
    expect(joern.parse).toEqual({ exit: 0, time: FIRST, mem: null });
    expect(stdout).toMatch(
      /^b: Joern was not measured again; its figure stays the largest process$/m,
    );
  });

  it.each([
    [
      'another cpg commit',
      { cpg: { cpg: { ...measuredStep(1, 1, 1, 1), commit: 'c2' } } },
      'cpg commit',
    ],
    [
      'a cpg tree with changes',
      { cpg: { cpg: { ...measuredStep(1, 1, 1, 1), dirty: true } } },
      'uncommitted',
    ],
    ['another commit of the project', { cpg: { commit: 'p2' } }, 'project commit'],
    ['another commit of the project under Joern', { joern: { commit: 'p2' } }, 'project commit'],
    [
      'another Joern',
      { joern: { joern: { ...runOf('a').joern, version: 'joern 5' } } },
      'Joern version',
    ],
    ['another heap cap', { joern: { joern: { ...runOf('a').joern, xmx: '8g' } } }, 'heap cap'],
    ['another scope', { row: 'why\t--ignore y' }, 'corpus.tsv'],
    [
      'a step that failed',
      { cpg: { cpg: { ...measuredStep(1, 1, 1, 1), exit: 137 } } },
      'exit 137',
    ],
    ['no tree memory', { cpg: { cpg: { ...measuredStep(1, 1, 1, 1), mem: null } } }, 'no memory'],
  ])('refuses %s, and writes nothing', (_what, change, why) => {
    const at = planted(change);
    const before = both(at.target);
    const { status, stderr } = apply(at);
    expect(status).toBe(1);
    expect(stderr).toContain(why);
    expect(both(at.target)).toEqual(before);
  });

  it('refuses a folder without rounds, and a project whose cpg was not measured', () => {
    const at = planted();
    expect(apply({ ...at, measure: join(at.target, 'a') })).toMatchObject({ status: 1 });
    write(join(at.target, 'c/run.json'), runOf('c', { cpg: { time: FIRST } }));
    const { status, stderr } = apply(at);
    expect([status, stderr]).toEqual([1, expect.stringContaining('c: no round measured cpg')]);
  });
});
