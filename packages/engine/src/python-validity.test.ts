// BMO-191 (sprint PV1a; owner decision 348, controller decisions 348a and 348d Q2-Q4): a file's
// verdict over its target (judgePython), the FILE's syntax_error (fileSyntaxError), a run's rows and
// warnings (summarizeValidity) and their composition (validateFiles). Every expected value comes from
// python-validity.ts's doc comments and decision 348d, never from running the code. The check is a
// scripted oracle, so every rule is pinned on any machine, CPython or none.

import type { ExtractedFile } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import {
  fileSyntaxError,
  judgePython,
  summarizeValidity,
  validateFiles,
  type CheckOutcome,
  type FileJudgement,
  type Judgement,
  type PythonLocation,
  type PythonValidator,
} from './python-validity';
import type { PythonRelease, PythonTarget, PythonTargets } from './python-versions';

function wp(p: string): WorkspacePath {
  if (!isWorkspacePath(p)) throw new Error(`not a workspace path: ${p}`);
  return p;
}

const ALL: readonly PythonRelease[] = ['3.11', '3.12', '3.13', '3.14', '3.15'];
const declared = (releases: readonly PythonRelease[]): PythonTarget => ({
  source: wp('pyproject.toml'),
  releases,
  note: null,
  declared: true,
});
const UNDECLARED: PythonTarget = { source: 'default', releases: ALL, note: null, declared: false };

const ACC: CheckOutcome = { kind: 'accepted' };
const rej = (line: number, column: number, type: string, message: string): CheckOutcome => ({
  kind: 'rejected',
  line,
  column,
  type,
  message,
});
const unc = (reason: string): CheckOutcome => ({ kind: 'unchecked', reason });

/**
 * A scripted CPython: `table` gives each release's outcome; `asked` records every ask in call order.
 * A release the table lacks fails the test: the rule asked a release it must not.
 */
function oracle(table: Partial<Record<PythonRelease, CheckOutcome>>) {
  const asked: PythonRelease[] = [];
  const check = (release: PythonRelease): Promise<CheckOutcome> => {
    asked.push(release);
    const outcome = table[release];
    return outcome === undefined
      ? Promise.reject(new Error(`asked ${release}, which the case does not script`))
      : Promise.resolve(outcome);
  };
  return { check, asked };
}

const sorted = (xs: readonly string[]): string[] => [...xs].toSorted();

const fj = (
  judgement: Judgement,
  outcomes: readonly (readonly [PythonRelease, CheckOutcome])[],
): FileJudgement => ({ judgement, outcomes: new Map(outcomes) });

function extracted(path: string, syntaxError?: string): ExtractedFile {
  return {
    path: wp(path),
    grammarId: 'python',
    revision_id: `rev-${path}`,
    nodes: [],
    symbols: [],
    edges: [],
    refSites: [],
    stats: { astNodesVisited: 1, structuralNodes: 1, expressionNodes: 0, lineCount: 1 },
    elementDigest: `digest-${path}`,
    interfaceHash: `hash-${path}`,
    ...(syntaxError === undefined ? {} : { syntaxError }),
  };
}
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

describe('judgePython: a declared range (decision 348d Q2)', () => {
  it('every release of the range accepts: valid, and every release of the range was asked, the oldest first', async () => {
    const o = oracle({ '3.11': ACC, '3.12': ACC, '3.13': ACC, '3.14': ACC, '3.15': ACC });
    const r = await judgePython(declared(ALL), o.check);
    expect(r.judgement).toEqual({ kind: 'valid' });
    expect(o.asked[0]).toBe('3.11');
    expect(sorted(o.asked)).toEqual([...ALL]);
    expect(new Map(r.outcomes)).toEqual(new Map(ALL.map((rel) => [rel, ACC])));
  });

  it('the oldest release could not judge it: unchecked there, and no newer release is asked in its place', async () => {
    const o = oracle({ '3.11': unc('no CPython 3.11 found') });
    const r = await judgePython(declared(ALL), o.check);
    expect(r.judgement).toEqual({
      kind: 'unchecked',
      syntaxError: '1:0 unchecked 3.11: no CPython 3.11 found',
      release: '3.11',
    });
    expect(o.asked).toEqual(['3.11']);
    expect(new Map(r.outcomes)).toEqual(new Map([['3.11', unc('no CPython 3.11 found')]]));
  });

  it('the oldest rejects and the next accepts: rejected at the oldest, accepted by the next', async () => {
    const o = oracle({
      '3.11': rej(1, 4, 'SyntaxError', 'invalid syntax'),
      '3.12': ACC,
      '3.13': ACC,
      '3.14': ACC,
      '3.15': ACC,
    });
    const r = await judgePython(declared(ALL), o.check);
    expect(r.judgement).toEqual({
      kind: 'rejected',
      syntaxError: '1:4 rejected 3.11 SyntaxError: invalid syntax; accepted by 3.12',
    });
    // Step 2 asked the whole range; step 4 reuses those outcomes and asks nothing twice.
    expect(sorted(o.asked)).toEqual([...ALL]);
  });

  it('a range from 3.13: releases before it are never asked; the first accepting release after the rejecting one is named', async () => {
    const o = oracle({
      '3.13': rej(2, 0, 'SyntaxError', 'm13'),
      '3.14': rej(2, 1, 'SyntaxError', 'm14'),
      '3.15': ACC,
    });
    const r = await judgePython(declared(['3.13', '3.14', '3.15']), o.check);
    expect(r.judgement).toEqual({
      kind: 'rejected',
      syntaxError: '2:0 rejected 3.13 SyntaxError: m13; accepted by 3.15',
    });
    expect(sorted(o.asked)).toEqual(['3.13', '3.14', '3.15']);
  });

  it('a one-release range: the release after it is asked outside the range, and asking stops at the first accept', async () => {
    const o = oracle({ '3.11': rej(3, 2, 'SyntaxError', 'm'), '3.12': ACC });
    const r = await judgePython(declared(['3.11']), o.check);
    expect(r.judgement).toEqual({
      kind: 'rejected',
      syntaxError: '3:2 rejected 3.11 SyntaxError: m; accepted by 3.12',
    });
    expect(o.asked).toEqual(['3.11', '3.12']);
    expect(new Map(r.outcomes)).toEqual(
      new Map<PythonRelease, CheckOutcome>([
        ['3.11', rej(3, 2, 'SyntaxError', 'm')],
        ['3.12', ACC],
      ]),
    );
  });

  it('outside the range, releases are asked one at a time in order, past one that cannot judge and one that rejects', async () => {
    const o = oracle({
      '3.11': rej(1, 0, 'SyntaxError', 'm'),
      '3.12': unc('no CPython 3.12 found'),
      '3.13': rej(1, 0, 'SyntaxError', 'm'),
      '3.14': ACC,
    });
    const r = await judgePython(declared(['3.11']), o.check);
    expect(r.judgement).toEqual({
      kind: 'rejected',
      syntaxError: '1:0 rejected 3.11 SyntaxError: m; accepted by 3.14',
    });
    expect(o.asked).toEqual(['3.11', '3.12', '3.13', '3.14']);
  });

  it('no release after the rejecting one accepts: no suffix, and every later release was asked', async () => {
    const o = oracle({
      '3.11': rej(5, 6, 'SyntaxError', 'm11'),
      '3.12': rej(5, 6, 'SyntaxError', 'm12'),
      '3.13': rej(5, 6, 'SyntaxError', 'm13'),
      '3.14': rej(5, 6, 'SyntaxError', 'm14'),
      '3.15': rej(5, 6, 'SyntaxError', 'm15'),
    });
    const r = await judgePython(declared(['3.11', '3.12']), o.check);
    expect(r.judgement).toEqual({
      kind: 'rejected',
      syntaxError: '5:6 rejected 3.11 SyntaxError: m11',
    });
    expect(sorted(o.asked)).toEqual([...ALL]);
    expect(o.asked.slice(2)).toEqual(['3.13', '3.14', '3.15']);
  });

  it('the oldest accepts and a later release of the range rejects: rejected at the oldest that rejected, with its own outcome', async () => {
    const o = oracle({
      '3.11': ACC,
      '3.12': ACC,
      '3.13': rej(4, 8, 'SyntaxError', 'm13'),
      '3.14': rej(9, 9, 'SyntaxError', 'm14'),
      '3.15': rej(9, 9, 'SyntaxError', 'm15'),
    });
    const r = await judgePython(declared(ALL), o.check);
    expect(r.judgement).toEqual({
      kind: 'rejected',
      syntaxError: '4:8 rejected 3.13 SyntaxError: m13',
    });
  });

  it('a later release that could not judge it is passed over: the rejection after it is the verdict', async () => {
    const o = oracle({
      '3.11': ACC,
      '3.12': unc('CPython 3.12 timed out after 2000 ms'),
      '3.13': ACC,
      '3.14': rej(1, 1, 'SyntaxError', 'm14'),
      '3.15': ACC,
    });
    const r = await judgePython(declared(ALL), o.check);
    expect(r.judgement).toEqual({
      kind: 'rejected',
      syntaxError: '1:1 rejected 3.14 SyntaxError: m14; accepted by 3.15',
    });
  });

  it('the oldest accepts, a later release could not judge it and none rejects: valid', async () => {
    const o = oracle({
      '3.11': ACC,
      '3.12': unc('no CPython 3.12 found'),
      '3.13': ACC,
      '3.14': ACC,
      '3.15': ACC,
    });
    const r = await judgePython(declared(ALL), o.check);
    expect(r.judgement).toEqual({ kind: 'valid' });
    expect(r.outcomes.get('3.12')).toEqual(unc('no CPython 3.12 found'));
  });

  it("CPython's message: each run of CR and LF is one space; an empty message leaves the type alone", async () => {
    const multi = oracle({ '3.12': rej(1, 0, 'SyntaxError', 'a\r\nb\n\nc\rd'), '3.13': ACC });
    expect((await judgePython(declared(['3.12']), multi.check)).judgement).toEqual({
      kind: 'rejected',
      syntaxError: '1:0 rejected 3.12 SyntaxError: a b c d; accepted by 3.13',
    });
    const empty = oracle({
      '3.14': rej(1, 0, 'MemoryError', ''),
      '3.15': rej(1, 0, 'MemoryError', ''),
    });
    expect((await judgePython(declared(['3.14']), empty.check)).judgement).toEqual({
      kind: 'rejected',
      syntaxError: '1:0 rejected 3.14 MemoryError',
    });
  });
});

describe('judgePython: an undeclared range (decision 348d Q2)', () => {
  it('the newest release accepts: valid, and no other release is asked', async () => {
    const o = oracle({ '3.15': ACC });
    const r = await judgePython(UNDECLARED, o.check);
    expect(r.judgement).toEqual({ kind: 'valid' });
    expect(o.asked).toEqual(['3.15']);
  });

  it('newest first, one at a time, past one that cannot judge, to the first accept: valid', async () => {
    const o = oracle({
      '3.15': unc('no CPython 3.15 found'),
      '3.14': rej(1, 0, 'X', 'm'),
      '3.13': ACC,
    });
    const r = await judgePython(UNDECLARED, o.check);
    expect(r.judgement).toEqual({ kind: 'valid' });
    expect(o.asked).toEqual(['3.15', '3.14', '3.13']);
  });

  it('every release rejects: rejected at the newest, with its own outcome, and no suffix', async () => {
    const o = oracle({
      '3.15': rej(2, 3, 'SyntaxError', 'm15'),
      '3.14': rej(2, 3, 'SyntaxError', 'm14'),
      '3.13': rej(2, 3, 'SyntaxError', 'm13'),
      '3.12': rej(2, 3, 'SyntaxError', 'm12'),
      '3.11': rej(9, 9, 'SyntaxError', 'm11'),
    });
    const r = await judgePython(UNDECLARED, o.check);
    expect(r.judgement).toEqual({
      kind: 'rejected',
      syntaxError: '2:3 rejected 3.15 SyntaxError: m15',
    });
    expect(o.asked).toEqual(['3.15', '3.14', '3.13', '3.12', '3.11']);
  });

  it('none accepts and some could not judge: unchecked at the newest of those, naming the releases that rejected it, oldest first', async () => {
    const o = oracle({
      '3.15': unc('r15'),
      '3.14': rej(1, 0, 'SyntaxError', 'm'),
      '3.13': unc('r13'),
      '3.12': rej(1, 0, 'SyntaxError', 'm'),
      '3.11': rej(1, 0, 'SyntaxError', 'm'),
    });
    const r = await judgePython(UNDECLARED, o.check);
    expect(r.judgement).toEqual({
      kind: 'unchecked',
      syntaxError: '1:0 unchecked 3.15: r15; rejected by 3.11, 3.12, 3.14',
      release: '3.15',
    });
    expect(r.outcomes.size).toBe(5);
  });

  it('the newest rejects and the rest could not judge: unchecked at the newest that could not', async () => {
    const o = oracle({
      '3.15': rej(1, 0, 'SyntaxError', 'm'),
      '3.14': unc('r14'),
      '3.13': unc('r13'),
      '3.12': unc('r12'),
      '3.11': unc('r11'),
    });
    expect((await judgePython(UNDECLARED, o.check)).judgement).toEqual({
      kind: 'unchecked',
      syntaxError: '1:0 unchecked 3.14: r14; rejected by 3.15',
      release: '3.14',
    });
  });

  it('no release could judge it: unchecked at the newest, no suffix', async () => {
    const o = oracle({
      '3.15': unc('r15'),
      '3.14': unc('r14'),
      '3.13': unc('r13'),
      '3.12': unc('r12'),
      '3.11': unc('r11'),
    });
    expect((await judgePython(UNDECLARED, o.check)).judgement).toEqual({
      kind: 'unchecked',
      syntaxError: '1:0 unchecked 3.15: r15',
      release: '3.15',
    });
  });
});

describe('fileSyntaxError: CPython first, then the tree, then unchecked (decision 348d Q3)', () => {
  const REJECTED: Judgement = { kind: 'rejected', syntaxError: '2:5 rejected 3.12 SyntaxError: m' };
  const UNCHECKED: Judgement = {
    kind: 'unchecked',
    syntaxError: '1:0 unchecked 3.12: no CPython 3.12 found',
    release: '3.12',
  };
  const VALID: Judgement = { kind: 'valid' };
  it.each([
    ['rejected over the tree damage', '7:1 error', REJECTED, REJECTED.syntaxError],
    ['rejected, no tree damage', undefined, REJECTED, REJECTED.syntaxError],
    ['valid keeps the tree damage', '7:1 error', VALID, '7:1 error'],
    ['unchecked keeps the tree damage', '7:1 missing', UNCHECKED, '7:1 missing'],
    ['unchecked, no tree damage', undefined, UNCHECKED, UNCHECKED.syntaxError],
    ['valid, no tree damage', undefined, VALID, undefined],
  ] as const)('%s', (_label, tree, judgement, want) => {
    expect(fileSyntaxError(tree, judgement)).toBe(want);
  });
});

describe("summarizeValidity: a run's rows and warnings (decision 348d Q4)", () => {
  const NONE_311 = 'no CPython 3.11 found';
  const TIMEOUT_315 = 'CPython 3.15 timed out after 2000 ms';
  const FAILED_315 = 'the CPython 3.15 checker failed 3 times';
  const R = rej(1, 0, 'SyntaxError', 'm');
  // Given out of release order: the rows come in PYTHON_RELEASES order.
  const FILES: readonly FileJudgement[] = [
    // A: valid at 3.12
    fj({ kind: 'valid' }, [['3.12', ACC]]),
    // B, C: unchecked at a missing 3.11
    fj({ kind: 'unchecked', syntaxError: `1:0 unchecked 3.11: ${NONE_311}`, release: '3.11' }, [
      ['3.11', unc(NONE_311)],
    ]),
    fj({ kind: 'unchecked', syntaxError: `1:0 unchecked 3.11: ${NONE_311}`, release: '3.11' }, [
      ['3.11', unc(NONE_311)],
    ]),
    // D: 3.15 timed out on it, 3.14 accepted it: valid, so not unchecked at 3.15
    fj({ kind: 'valid' }, [
      ['3.15', unc(TIMEOUT_315)],
      ['3.14', ACC],
    ]),
    // E: rejected at 3.12, accepted by 3.13
    fj({ kind: 'rejected', syntaxError: '1:0 rejected 3.12 SyntaxError: m; accepted by 3.13' }, [
      ['3.12', R],
      ['3.13', ACC],
    ]),
    // F: unchecked at 3.15 (its checker gave up), rejected by 3.12 to 3.14, 3.11 missing
    fj(
      {
        kind: 'unchecked',
        syntaxError: `1:0 unchecked 3.15: ${FAILED_315}; rejected by 3.12, 3.13, 3.14`,
        release: '3.15',
      },
      [
        ['3.15', unc(FAILED_315)],
        ['3.14', R],
        ['3.13', R],
        ['3.12', R],
        ['3.11', unc(NONE_311)],
      ],
    ),
  ];
  const LOCATIONS = new Map<PythonRelease, PythonLocation>([
    ['3.15', { kind: 'found', command: '/opt/py315' }],
    ['3.11', { kind: 'unavailable', reason: NONE_311 }],
    ['3.13', { kind: 'found', command: '/opt/py313' }],
    ['3.12', { kind: 'found', command: '/usr/bin/python3.12' }],
    ['3.14', { kind: 'found', command: '/opt/py314' }],
  ]);

  it('one row per release asked, oldest first: judged, not judged, unchecked and the reason', () => {
    expect(summarizeValidity(FILES, LOCATIONS).releases).toEqual([
      // B, C and F could not be judged; B and C are unchecked at 3.11 (F is unchecked at 3.15)
      {
        release: '3.11',
        interpreter: null,
        reason: NONE_311,
        judged: 0,
        notJudged: 3,
        unchecked: 2,
      },
      // A accepted, E and F rejected
      {
        release: '3.12',
        interpreter: '/usr/bin/python3.12',
        reason: null,
        judged: 3,
        notJudged: 0,
        unchecked: 0,
      },
      {
        release: '3.13',
        interpreter: '/opt/py313',
        reason: null,
        judged: 2,
        notJudged: 0,
        unchecked: 0,
      },
      {
        release: '3.14',
        interpreter: '/opt/py314',
        reason: null,
        judged: 2,
        notJudged: 0,
        unchecked: 0,
      },
      // D and F could not be judged at 3.15; only F is unchecked there, so its reason is the row's
      {
        release: '3.15',
        interpreter: '/opt/py315',
        reason: FAILED_315,
        judged: 0,
        notJudged: 2,
        unchecked: 1,
      },
    ]);
  });

  it('one warning per release that left a file unchecked, in release order; the cause once, not per file', () => {
    expect(summarizeValidity(FILES, LOCATIONS).warnings).toEqual([
      `${NONE_311}: 2 files unchecked; set CPG_PYTHON_3_11 or install it`,
      `CPython 3.15 at /opt/py315: 1 file unchecked: ${FAILED_315}`,
    ]);
  });

  it('a row with files not judged but none unchecked has its first reason and no warning', () => {
    const files = [
      fj({ kind: 'valid' }, [
        ['3.15', unc(TIMEOUT_315)],
        ['3.14', ACC],
      ]),
      fj({ kind: 'valid' }, [
        ['3.15', unc('the CPython 3.15 checker exited (code 1)')],
        ['3.14', ACC],
      ]),
    ];
    const s = summarizeValidity(files, LOCATIONS);
    expect(s.releases[1]).toEqual({
      release: '3.15',
      interpreter: '/opt/py315',
      reason: TIMEOUT_315,
      judged: 0,
      notJudged: 2,
      unchecked: 0,
    });
    expect(s.warnings).toEqual([]);
  });

  it('the newest release missing: the env name is CPG_PYTHON_3_15, one file is singular', () => {
    const none = 'CPG_PYTHON_3_15 is /x/py, which is not a file';
    const s = summarizeValidity(
      [
        fj({ kind: 'unchecked', syntaxError: `1:0 unchecked 3.15: ${none}`, release: '3.15' }, [
          ['3.15', unc(none)],
        ]),
      ],
      new Map([['3.15', { kind: 'unavailable', reason: none }]]),
    );
    expect(s.warnings).toEqual([`${none}: 1 file unchecked; set CPG_PYTHON_3_15 or install it`]);
    expect(s.releases).toEqual([
      { release: '3.15', interpreter: null, reason: none, judged: 0, notJudged: 1, unchecked: 1 },
    ]);
  });

  it('no file: no row, no warning', () => {
    expect(summarizeValidity([], LOCATIONS)).toEqual({ releases: [], warnings: [] });
  });
});

/** A validator over scripted texts: `verdicts[text][release]`; it records each check's text. */
function scripted(
  verdicts: Readonly<Record<string, Partial<Record<PythonRelease, CheckOutcome>>>>,
  locations: ReadonlyMap<PythonRelease, PythonLocation>,
): PythonValidator & { seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    check(release, source) {
      const text = dec(source);
      seen.push(`${release} ${text}`);
      const outcome = verdicts[text]?.[release];
      return outcome === undefined
        ? Promise.reject(new Error(`unscripted: ${release} ${text}`))
        : Promise.resolve(outcome);
    },
    locations: () => locations,
    dispose() {},
  };
}

describe('validateFiles: each file with its syntax_error, in the order given (decision 348d Q3, Q4)', () => {
  it('the judged text replaces the extraction syntaxError by fileSyntaxError; the key is absent when there is none; every other field is kept', async () => {
    const LOC = new Map<PythonRelease, PythonLocation>([
      ['3.11', { kind: 'unavailable', reason: 'no CPython 3.11 found' }],
      ['3.12', { kind: 'found', command: '/py312' }],
      ['3.13', { kind: 'found', command: '/py313' }],
      ['3.14', { kind: 'unavailable', reason: 'no CPython 3.14 found' }],
      ['3.15', { kind: 'unavailable', reason: 'no CPython 3.15 found' }],
    ]);
    // The undeclared files are asked newest first, down to 3.11: none can judge them.
    const NOBODY = {
      '3.15': unc('no CPython 3.15 found'),
      '3.14': unc('no CPython 3.14 found'),
      '3.13': unc('CPython 3.13 timed out after 2000 ms'),
      '3.12': unc('CPython 3.12 timed out after 2000 ms'),
      '3.11': unc('no CPython 3.11 found'),
    };
    const v = scripted(
      {
        'bad\n': { '3.12': rej(1, 2, 'SyntaxError', 'm'), '3.13': ACC },
        'good\n': { '3.12': ACC, '3.13': ACC },
        'tree-only\n': { '3.12': ACC, '3.13': ACC },
        'stub\n': NOBODY,
        'lost\n': NOBODY,
      },
      LOC,
    );
    const range = declared(['3.12', '3.13']);
    // pkg/*.py are governed by a declared 3.12-3.13 range; the rest by the default
    const targets: PythonTargets = {
      targetOf: (path) => (path.startsWith('pkg/') ? range : UNDECLARED),
    };
    const files = [
      { file: extracted('pkg/bad.py', '4:0 error'), bytes: enc('bad\n') },
      { file: extracted('pkg/good.py'), bytes: enc('good\n') },
      { file: extracted('pkg/tree.py', '3:3 missing'), bytes: enc('tree-only\n') },
      { file: extracted('types.py'), bytes: enc('stub\n') },
      { file: extracted('old.py', '2:2 error'), bytes: enc('lost\n') },
    ];
    const out = await validateFiles(v, targets, files);
    expect(out.files.map((f) => f.path)).toEqual([
      'pkg/bad.py',
      'pkg/good.py',
      'pkg/tree.py',
      'types.py',
      'old.py',
    ]);
    // Each file's own bytes reached the check.
    expect(new Set(v.seen.map((line) => line.slice(5)))).toEqual(
      new Set(['bad\n', 'good\n', 'tree-only\n', 'stub\n', 'lost\n']),
    );
    expect(out.files.map((f) => f.syntaxError)).toEqual([
      '1:2 rejected 3.12 SyntaxError: m; accepted by 3.13',
      undefined,
      '3:3 missing',
      // the default range: no release could judge it, and nothing rejected it
      '1:0 unchecked 3.15: no CPython 3.15 found',
      // the tree's damage stands over unchecked (the file still counts unchecked at 3.15)
      '2:2 error',
    ]);
    expect('syntaxError' in (out.files[1] ?? {})).toBe(false);
    const { syntaxError: _s, ...rest } = out.files[0] ?? extracted('x.py');
    const { syntaxError: _t, ...given } = extracted('pkg/bad.py', '4:0 error');
    expect(rest).toEqual(given);
    expect(out.report.state).toBe('on');
    expect(out.report.releases.map((r) => [r.release, r.judged, r.notJudged, r.unchecked])).toEqual(
      [
        ['3.11', 0, 2, 0],
        ['3.12', 3, 2, 0],
        ['3.13', 3, 2, 0],
        ['3.14', 0, 2, 0],
        ['3.15', 0, 2, 2],
      ],
    );
    expect(out.warnings).toEqual([
      'no CPython 3.15 found: 2 files unchecked; set CPG_PYTHON_3_15 or install it',
    ]);
  });
});

// ── round two (test review of c51dad4) ──

/** A CPython whose every ask waits until the test answers it; `asked` in call order. */
function deferredOracle() {
  const asked: PythonRelease[] = [];
  const answers = new Map<PythonRelease, (o: CheckOutcome) => void>();
  const check = (release: PythonRelease): Promise<CheckOutcome> => {
    asked.push(release);
    return new Promise((resolve) => answers.set(release, resolve));
  };
  const answer = (release: PythonRelease, outcome: CheckOutcome): void => {
    const resolve = answers.get(release);
    if (resolve === undefined) throw new Error(`${release} was not asked`);
    resolve(outcome);
  };
  return { check, asked, answer };
}
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('judgePython: ask order (round two)', () => {
  it('declared step 2: after the oldest answers, every other release of the range is asked before any answers', async () => {
    const o = deferredOracle();
    const r = judgePython(declared(ALL), o.check);
    await flush();
    expect(o.asked).toEqual(['3.11']);
    o.answer('3.11', ACC);
    await flush();
    expect(sorted(o.asked)).toEqual([...ALL]);
    for (const rel of ALL.slice(1)) o.answer(rel, ACC);
    expect((await r).judgement).toEqual({ kind: 'valid' });
  });

  it('a range with a gap: the first accepting release after the rejecting one is taken in release order, inside the range or not', async () => {
    // e.g. ">=3.11,!=3.12.*,!=3.13.*,<3.15": 3.11 and 3.14
    const o = oracle({ '3.11': rej(1, 3, 'SyntaxError', 'm'), '3.14': ACC, '3.12': ACC });
    const r = await judgePython(declared(['3.11', '3.14']), o.check);
    expect(r.judgement).toEqual({
      kind: 'rejected',
      syntaxError: '1:3 rejected 3.11 SyntaxError: m; accepted by 3.12',
    });
    expect(o.asked).toEqual(['3.11', '3.14', '3.12']);
  });
});

describe("summarizeValidity: a row's reason (round two)", () => {
  it('the reason of the first file left unchecked at the release, ahead of an earlier file only not judged there', () => {
    const files = [
      // first in order, but valid: not judged at 3.12 only
      fj({ kind: 'valid' }, [
        ['3.12', unc('CPython 3.12 timed out after 2000 ms')],
        ['3.13', ACC],
      ]),
      fj({ kind: 'unchecked', syntaxError: '1:0 unchecked 3.12: first', release: '3.12' }, [
        ['3.12', unc('first')],
      ]),
      fj({ kind: 'unchecked', syntaxError: '1:0 unchecked 3.12: second', release: '3.12' }, [
        ['3.12', unc('second')],
      ]),
    ];
    const locations = new Map<PythonRelease, PythonLocation>([
      ['3.12', { kind: 'found', command: '/py312' }],
      ['3.13', { kind: 'found', command: '/py313' }],
    ]);
    const s = summarizeValidity(files, locations);
    expect(s.releases[0]).toEqual({
      release: '3.12',
      interpreter: '/py312',
      reason: 'first',
      judged: 0,
      notJudged: 3,
      unchecked: 2,
    });
    expect(s.warnings).toEqual(['CPython 3.12 at /py312: 2 files unchecked: first']);
  });
});

describe('validateFiles: concurrency (round two)', () => {
  it('every file is asked before any answer comes back', async () => {
    const asked: string[] = [];
    const pendingChecks: (() => void)[] = [];
    const validator: PythonValidator = {
      check(release, source) {
        asked.push(`${release} ${dec(source)}`);
        return new Promise((resolve) => pendingChecks.push(() => resolve(ACC)));
      },
      locations: () => new Map([['3.13', { kind: 'found', command: '/py313' }]]),
      dispose() {},
    };
    const range = declared(['3.13']);
    const out = validateFiles(validator, { targetOf: () => range }, [
      { file: extracted('a.py'), bytes: enc('a\n') },
      { file: extracted('b.py'), bytes: enc('b\n') },
      { file: extracted('c.py'), bytes: enc('c\n') },
    ]);
    await flush();
    expect(asked).toEqual(['3.13 a\n', '3.13 b\n', '3.13 c\n']);
    for (const done of pendingChecks) done();
    expect((await out).files.map((f) => f.path)).toEqual(['a.py', 'b.py', 'c.py']);
  });
});
