// BMO-161 RED (controller decision 323): timed() records each resolve() of a link and changes
// nothing else. Expected values from timing.ts's contract by hand.
import type { RefSite, Resolution, ResolveBatch } from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { fakeLink, site, taggedLookup, wp } from './fake-link.test.support';
import { timed, type LinkTiming } from './timing';

const CTX = {};

const answer = (ref: RefSite): Resolution | undefined => {
  const n = Number(ref.id.split(':').at(-1));
  if (n === 0)
    return {
      refId: ref.id,
      status: 'resolved',
      target: { fqn: 'x' },
      resolvedBy: 'f',
      confidence: 1,
    };
  if (n === 1)
    return {
      refId: ref.id,
      status: 'external',
      target: { fqn: 'y' },
      resolvedBy: 'f',
      confidence: 1,
    };
  if (n === 2)
    return {
      refId: ref.id,
      status: 'ambiguous',
      target: { fqn: 'z' },
      resolvedBy: 'f',
      confidence: 0.5,
    };
  if (n === 3) return { refId: ref.id, status: 'dynamic', resolvedBy: 'f', confidence: 0 };
  return undefined;
};

describe('timed', () => {
  it('records link, file, sites, answered (resolved, external, ambiguous), timedOut and ms; returns the same batch', async () => {
    const inner = fakeLink({ answer, timedOut: { 'a.py': 2 } });
    const records: LinkTiming[] = [];
    const clock = [100, 137.5];
    const link = timed(
      inner,
      (t) => records.push(t),
      () => clock.shift() ?? 0,
    );
    const refs = [0, 1, 2, 3, 4].map((n) => site('a.py', n));
    const batch = await link.resolve(wp('a.py'), refs, CTX);
    expect(records).toEqual([
      { link: 'fake-checker', file: 'a.py', sites: 5, answered: 3, timedOut: 2, ms: 37.5 },
    ]);
    expect(batch.resolutions.map((r) => r.status)).toEqual([
      'resolved',
      'external',
      'ambiguous',
      'dynamic',
      'unresolved',
    ]);
    expect(inner.calls).toEqual(['resolve a.py 5']);
  });

  it('the very batch object the link returned', async () => {
    const inner = fakeLink();
    let returned: ResolveBatch | undefined;
    const original = inner.resolve.bind(inner);
    const spyLink = {
      ...inner,
      async resolve(...args: Parameters<typeof inner.resolve>) {
        const batch = await original(...args);
        returned = batch;
        return batch;
      },
    };
    const link = timed(
      spyLink,
      () => {},
      () => 0,
    );
    expect(await link.resolve(wp('b.py'), [site('b.py', 0)], CTX)).toBe(returned);
  });

  it('id, precision and capabilities are the link own; open, fileChanged, close and status pass through', async () => {
    const inner = fakeLink();
    const link = timed(
      inner,
      () => {},
      () => 0,
    );
    expect([link.id, link.precision, link.capabilities]).toEqual([
      inner.id,
      inner.precision,
      inner.capabilities,
    ]);
    expect(link.capabilities).toBe(inner.capabilities);
    const workspace = { rootPath: '/ws', definitions: taggedLookup('one') };
    await link.open(workspace);
    await link.fileChanged(wp('a.py'), 'text');
    await link.fileChanged(wp('a.py'), null);
    expect(link.status()).toEqual(inner.status());
    await link.close();
    expect(inner.calls).toEqual([
      'open /ws',
      'fileChanged a.py "text"',
      'fileChanged a.py null',
      'close',
    ]);
    expect(inner.opened[0]).toBe(workspace);
  });

  it('a rejected resolve records nothing and rejects with the same error', async () => {
    const records: LinkTiming[] = [];
    const link = timed(
      fakeLink({ reject: 'bad.py' }),
      (t) => records.push(t),
      () => 0,
    );
    await expect(link.resolve(wp('bad.py'), [site('bad.py', 0)], CTX)).rejects.toThrow(
      'rejected bad.py',
    );
    expect(records).toEqual([]);
  });
});
