// BMO-161 RED (controller decision 323): the emulated session server keeps one checker open across
// passes, repoints its lookup at each pass's, and tells it about changed and deleted files from disk.
// Expected values from session.ts's contract by hand.
import type { WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { fakeLink, site, taggedLookup, wp } from './fake-link.test.support';
import { sessionChecker } from './session';

const CTX = {};

/** A disk the test edits: path -> text, absent = deleted; every read is logged. */
function disk(initial: Record<string, string>) {
  const files = new Map(Object.entries(initial));
  const reads: string[] = [];
  return {
    files,
    reads,
    read: async (file: WorkspacePath): Promise<string | null> => {
      reads.push(file);
      return files.get(file) ?? null;
    },
  };
}

describe('sessionChecker', () => {
  it('the first open opens the checker once; later opens never do; close does nothing; dispose closes once', async () => {
    const inner = fakeLink();
    const d = disk({});
    const s = sessionChecker(inner, d.read);
    expect(s.opens).toBe(0);
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('one') });
    await s.link.close();
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('two') });
    await s.link.close();
    expect(s.opens).toBe(2);
    expect(inner.calls).toEqual(['open /ws']);
    await s.dispose();
    await s.dispose();
    expect(inner.calls).toEqual(['open /ws', 'close']);
  });

  it('dispose before any open closes nothing', async () => {
    const inner = fakeLink();
    await sessionChecker(inner, disk({}).read).dispose();
    expect(inner.calls).toEqual([]);
  });

  it("the checker's lookup answers from the latest pass's lookup, every member, at call time", async () => {
    const inner = fakeLink();
    const s = sessionChecker(inner, disk({}).read);
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('one') });
    const lookup = inner.opened[0]?.definitions;
    if (lookup === undefined) throw new Error('not opened');
    expect(lookup.symbolAt(wp('a.py'), 1, 2)).toBe('one:at:a.py:1:2');
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('two') });
    expect([
      lookup.symbolAt(wp('a.py'), 1, 2),
      lookup.symbolNamed(wp('a.py'), 'n'),
      lookup.hasSymbol('two:x'),
      lookup.isIndexed(wp('two.py')),
      lookup.dunderAll(wp('a.py')),
      lookup.importBindings(wp('a.py')),
      lookup.moduleExports?.(wp('a.py')),
      lookup.definerExported?.(wp('a.py'), 'n'),
      lookup.symbolsNamed?.(wp('a.py'), 'n'),
      lookup.fallbackNamed?.(wp('a.py'), 'n'),
    ]).toEqual([
      'two:at:a.py:1:2',
      'two:named:a.py:n',
      true,
      true,
      ['two'],
      [{ module: 'two.mod', relativeDepth: 0, local: 'two:a.py' }],
      { entries: [{ name: 'two', local: 'two' }], complete: true },
      false,
      ['two:all:a.py:n'],
      'two:fb:a.py:n',
    ]);
    // A pass whose lookup lacks the optional members: they answer undefined.
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('three', false) });
    expect([
      lookup.moduleExports?.(wp('a.py')),
      lookup.definerExported?.(wp('a.py'), 'n'),
      lookup.symbolsNamed?.(wp('a.py'), 'n'),
      lookup.fallbackNamed?.(wp('a.py'), 'n'),
    ]).toEqual([undefined, undefined, undefined, undefined]);
    expect(lookup.symbolNamed(wp('a.py'), 'n')).toBe('three:named:a.py:n');
  });

  it('a file resolved the first time is not sent; changed text is sent before the resolve; unchanged is not', async () => {
    const inner = fakeLink();
    const d = disk({ 'a.py': 'v1' });
    const s = sessionChecker(inner, d.read);
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('one') });
    const batch = await s.link.resolve(wp('a.py'), [site('a.py', 0)], CTX);
    expect(batch.resolutions).toHaveLength(1);
    await s.link.resolve(wp('a.py'), [site('a.py', 0)], CTX);
    d.files.set('a.py', 'v2');
    await s.link.resolve(wp('a.py'), [site('a.py', 0), site('a.py', 1)], CTX);
    expect(inner.calls).toEqual([
      'open /ws',
      'resolve a.py 1',
      'resolve a.py 1',
      'fileChanged a.py "v2"',
      'resolve a.py 2',
    ]);
  });

  it('a later open tells the checker about every sent file now gone, in the order first sent, once', async () => {
    const inner = fakeLink();
    const d = disk({ 'b.py': 'b', 'a.py': 'a', 'c.py': 'c' });
    const s = sessionChecker(inner, d.read);
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('one') });
    await s.link.resolve(wp('b.py'), [site('b.py', 0)], CTX);
    await s.link.resolve(wp('a.py'), [site('a.py', 0)], CTX);
    await s.link.resolve(wp('c.py'), [site('c.py', 0)], CTX);
    d.files.delete('a.py');
    d.files.delete('b.py');
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('two') });
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('three') });
    expect(inner.calls.filter((c) => c.startsWith('fileChanged'))).toEqual([
      'fileChanged b.py null',
      'fileChanged a.py null',
    ]);
    // Back again: resolved anew, so not sent (the server reads it itself), then tracked again.
    d.files.set('a.py', 'a2');
    await s.link.resolve(wp('a.py'), [site('a.py', 0)], CTX);
    expect(inner.calls.at(-1)).toBe('resolve a.py 1');
  });

  // BMO-161 post (sabotage N10): sending a file again keeps its place in the record.
  it('a file sent again keeps the place it was first recorded in', async () => {
    const inner = fakeLink();
    const d = disk({ 'b.py': 'b', 'a.py': 'a' });
    const s = sessionChecker(inner, d.read);
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('one') });
    await s.link.resolve(wp('b.py'), [site('b.py', 0)], CTX);
    await s.link.resolve(wp('a.py'), [site('a.py', 0)], CTX);
    d.files.set('b.py', 'b2');
    await s.link.resolve(wp('b.py'), [site('b.py', 0)], CTX);
    await s.link.fileChanged(wp('b.py'), 'b3');
    d.files.delete('a.py');
    d.files.delete('b.py');
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('two') });
    expect(inner.calls.filter((c) => c.endsWith(' null'))).toEqual([
      'fileChanged b.py null',
      'fileChanged a.py null',
    ]);
  });

  it('a file that reads null at resolve is not sent and not recorded', async () => {
    const inner = fakeLink();
    const d = disk({});
    const s = sessionChecker(inner, d.read);
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('one') });
    await s.link.resolve(wp('gone.py'), [site('gone.py', 0)], CTX);
    d.reads.length = 0;
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('two') });
    expect(d.reads).toEqual([]);
    expect(inner.calls).toEqual(['open /ws', 'resolve gone.py 1']);
  });

  it("the chain's own fileChanged passes through and updates the record", async () => {
    const inner = fakeLink();
    const d = disk({ 'a.py': 'v1' });
    const s = sessionChecker(inner, d.read);
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('one') });
    await s.link.fileChanged(wp('a.py'), 'v1');
    // The record says v1, the disk says v1: nothing sent at resolve.
    await s.link.resolve(wp('a.py'), [site('a.py', 0)], CTX);
    await s.link.fileChanged(wp('a.py'), null);
    // Forgotten: the next open reads nothing.
    d.reads.length = 0;
    await s.link.open({ rootPath: '/ws', definitions: taggedLookup('two') });
    expect(d.reads).toEqual([]);
    expect(inner.calls).toEqual([
      'open /ws',
      'fileChanged a.py "v1"',
      'resolve a.py 1',
      'fileChanged a.py null',
    ]);
  });

  it('id, precision, capabilities and status are the checker own', () => {
    const inner = fakeLink();
    const { link } = sessionChecker(inner, disk({}).read);
    expect([link.id, link.precision, link.status()]).toEqual([
      inner.id,
      inner.precision,
      inner.status(),
    ]);
    expect(link.capabilities).toBe(inner.capabilities);
  });
});
