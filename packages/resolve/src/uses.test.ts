// answerOfUse and asCall (loop 13 decisions 596 and 597): a use of `e` as a value is answered as the
// call `e()` is, and names a target only when that is a function: a SYMBOL whose fqn ends `().`, or a
// field's that holds one. Since 2026-12-22 (owner request) a class too: a SYMBOL whose fqn ends `#`.
// Expected values from uses.ts's doc comments, by hand.
import { describe, expect, it } from 'vitest';
import { callSite, wsPath } from '../test/chain-contract';
import type { RefSite, Resolution } from './contract';
import { answerOfUse, asCall } from './uses';

const call = callSite('s1', 3);
const use: RefSite = { ...call, kind: 'reference' };
const A = wsPath('a.ts');
const at = (fqn: string) => ({ fqn, filePath: A });
const RUN = at('`a.ts`/Box#run().');
const HOLDS = at('`a.ts`/Box#onClose.');
const WIDTH = at('`a.ts`/Box#width.');
const BOX = at('`a.ts`/Box#');
const definitions = {
  holdsFunction: (path: string, fqn: string) => path === 'a.ts' && fqn === HOLDS.fqn,
};
const answer = (over: Partial<Resolution>): Resolution => ({
  refId: 's1',
  status: 'resolved',
  confidence: 0.8,
  resolvedBy: 'ts-path',
  ...over,
});
const BARE = answer({});

describe('asCall', () => {
  it('a use is asked as a call, everything else of the site kept; any other site is itself', () => {
    expect(asCall({ ...use, boundLocally: true })).toEqual({ ...call, boundLocally: true });
    expect(asCall(call)).toBe(call);
  });
});

describe('answerOfUse', () => {
  it.each([
    ['a function', RUN, RUN],
    ['a field that holds a function', HOLDS, HOLDS],
    ['a field that holds none', WIDTH, undefined],
    ['a class', BOX, BOX],
    ['a class declared in a function', at('`a.ts`/outer().Local#'), at('`a.ts`/outer().Local#')],
    ['a class with no file', { fqn: BOX.fqn }, { fqn: BOX.fqn }],
    ['a field with no file to ask about', { fqn: HOLDS.fqn }, undefined],
    ['a function with no file', { fqn: RUN.fqn }, { fqn: RUN.fqn }],
  ])('%s', (_name, target, kept) => {
    const got = answerOfUse(use, answer({ target }), definitions);
    // Status, confidence and resolver stay whatever is kept.
    expect(got).toStrictEqual(kept === undefined ? BARE : answer({ target: kept }));
  });

  it('a lookup without the member knows of no field that holds a function', () => {
    expect(answerOfUse(use, answer({ target: HOLDS }), {})).toStrictEqual(BARE);
    expect(answerOfUse(use, answer({ target: RUN }), {})).toStrictEqual(answer({ target: RUN }));
  });

  it('ambiguous: the candidates that are functions, the target among them', () => {
    const many = (candidates: readonly (typeof RUN)[], target = candidates[0]): Resolution =>
      answer({
        status: 'ambiguous',
        confidence: 0.5,
        ...(target === undefined ? {} : { target }),
        candidates,
      });
    const other = at('`a.ts`/Sub#run().');
    expect(answerOfUse(use, many([RUN, other], other), definitions)).toStrictEqual(
      many([RUN, other], other),
    );
    expect(answerOfUse(use, many([RUN, WIDTH, other]), definitions)).toStrictEqual(
      many([RUN, other]),
    );
    // The target is a plain field: the first function is, and one alone is no list.
    const { candidates: _candidates, ...one } = many([RUN]);
    expect(answerOfUse(use, many([WIDTH, RUN], WIDTH), definitions)).toStrictEqual(one);
    // A class is kept beside the functions; only plain fields go.
    const { candidates: _box, ...box } = many([BOX]);
    expect(answerOfUse(use, many([WIDTH, BOX]), definitions)).toStrictEqual(box);
    expect(answerOfUse(use, many([BOX, WIDTH, RUN]), definitions)).toStrictEqual(many([BOX, RUN]));
    const { candidates: _none, target: _target, ...none } = many([WIDTH, at('`a.ts`/Box#size.')]);
    expect(answerOfUse(use, many([WIDTH, at('`a.ts`/Box#size.')]), definitions)).toStrictEqual(
      none,
    );
  });

  it('the definition goes with the target it is of', () => {
    const definition = { filePath: A, position: { row: 1, column: 2 } };
    const both = answer({ target: RUN, definition });
    expect(answerOfUse(use, both, definitions)).toStrictEqual(both);
    expect(answerOfUse(use, answer({ target: WIDTH, definition }), definitions)).toStrictEqual(
      BARE,
    );
    // Another candidate becomes the target: the first function, without the plain field's definition.
    const other = at('`a.ts`/Sub#run().');
    const many = { status: 'ambiguous', confidence: 0.5 } as const;
    expect(
      answerOfUse(
        use,
        answer({ ...many, target: WIDTH, definition, candidates: [WIDTH, RUN, other] }),
        definitions,
      ),
    ).toStrictEqual(answer({ ...many, target: RUN, candidates: [RUN, other] }));
  });

  it('an answer with no target, and the answer of any other site, is left as it is', () => {
    const outside = answer({ status: 'external', reason: 'builtin' });
    expect(answerOfUse(use, outside, definitions)).toBe(outside);
    const typed = answer({ target: BOX });
    expect(answerOfUse(call, typed, definitions)).toBe(typed);
  });
});

// 2026-12-22 (owner request): a name written as a type is answered as the call at its place, and names
// a target only when that is a class: a SYMBOL whose fqn ends `#`. A function or a field is no type.
describe('a type site', () => {
  const typed: RefSite = { ...call, kind: 'type' };

  it('is asked as a call, everything else of the site kept', () => {
    expect(asCall({ ...typed, boundLocally: true })).toEqual({ ...call, boundLocally: true });
  });

  it.each([
    ['a class', BOX, BOX],
    ['a class with no file', { fqn: BOX.fqn }, { fqn: BOX.fqn }],
    ['a function', RUN, undefined],
    ['a field that holds a function', HOLDS, undefined],
    ['a plain field', WIDTH, undefined],
  ])('%s', (_name, target, kept) => {
    const got = answerOfUse(typed, answer({ target }), definitions);
    expect(got).toStrictEqual(kept === undefined ? BARE : answer({ target: kept }));
  });

  it('ambiguous: a class target stays the target; no class candidate leaves none', () => {
    const LID = at('`a.ts`/Lid#');
    const many = { status: 'ambiguous', confidence: 0.5 } as const;
    expect(
      answerOfUse(typed, answer({ ...many, target: LID, candidates: [BOX, LID] }), definitions),
    ).toStrictEqual(answer({ ...many, target: LID, candidates: [BOX, LID] }));
    expect(
      answerOfUse(typed, answer({ ...many, target: RUN, candidates: [RUN, WIDTH] }), definitions),
    ).toStrictEqual(answer(many));
  });

  it('ambiguous: the class candidates alone, the first of them the target when the target is none', () => {
    const LID = at('`a.ts`/Lid#');
    const many = {
      status: 'ambiguous',
      confidence: 0.5,
    } as const;
    expect(
      answerOfUse(
        typed,
        answer({ ...many, target: RUN, candidates: [RUN, BOX, LID] }),
        definitions,
      ),
    ).toStrictEqual(answer({ ...many, target: BOX, candidates: [BOX, LID] }));
  });
});
