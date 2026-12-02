// ParseServiceOptions.runtimeDir (stop-list 192; BMO-154 unit 2, decision 180c): the folder the native
// addon is loaded from, so an install without node_modules parses. Expected values: the option's doc
// comment, I10, I11 (the package anchor) and I15. The addon keeps no process-wide state between loads
// that a test could see, so the cases may run in any order.

import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ParseService } from './contract';
import { loadNativeParser, NATIVE_ADDONS, type NativeParser } from './native';
import { BUILTIN_LANGUAGES, createLanguageRegistry } from './registry';
import { createParseService, type ParseServiceOptions } from './service';

const ADDON = NATIVE_ADDONS[`${process.platform}-${process.arch}`] ?? '';
/** Where `bun run build:native` writes the host's addon. */
const BUILT = join(__dirname, '../native/dist', ADDON);
/** The package anchor: native/dist beside @cpg/parse's package.json, as require.resolve finds it. */
const ANCHOR = join(dirname(require.resolve('@cpg/parse/package.json')), 'native', 'dist');

function wp(path: string): WorkspacePath {
  if (!isWorkspacePath(path)) throw new Error(`not a workspace path: ${path}`);
  return path;
}

let temp = '';
beforeAll(() => {
  temp = mkdtempSync(join(tmpdir(), 'cpg-runtime-dir-'));
});
afterAll(() => {
  if (temp) rmSync(temp, { recursive: true, force: true });
});
const services: ParseService[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.dispose();
});

function make(over: Partial<Omit<ParseServiceOptions, 'registry'>>): ParseService {
  const registry = createLanguageRegistry();
  for (const language of BUILTIN_LANGUAGES) registry.register(language);
  registry.freeze();
  const service = createParseService({ registry, ...over });
  services.push(service);
  return service;
}
/** A new, empty folder under the temporary one. */
function folder(name: string): string {
  const dir = join(temp, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}
/** A loadParser that records each folder it is handed, then loads the real parser from the built one. */
function recording() {
  const dirs: string[] = [];
  const loadParser = (dir: string): NativeParser => {
    dirs.push(dir);
    return loadNativeParser({ dir: dirname(BUILT) });
  };
  return { dirs, loadParser };
}
const unavailable = (message: unknown) => [{ code: 'runtime-unavailable', message }];

describe('ParseServiceOptions.runtimeDir (stop-list 192, decision 180c)', () => {
  it('absent: the package anchor, native/dist beside @cpg/parse, and nothing else (I10, I11)', async () => {
    const r = recording();
    expect(await make({ loadParser: r.loadParser }).ensureReady(['python'])).toEqual([]);
    expect(r.dirs).toEqual([ANCHOR]);
  });

  it('absent, with the default loader: the built addon parses', async () => {
    const parsed = await make({}).parse({ key: wp('a.py'), text: 'x = 1\n' });
    expect(parsed.ok && [parsed.handle.rootType, parsed.handle.hasError]).toEqual([
      'module',
      false,
    ]);
    if (parsed.ok) parsed.handle.release();
  });

  it('given: handed to the loader exactly as given', async () => {
    const r = recording();
    const given = folder('given');
    const s = make({ runtimeDir: given, loadParser: r.loadParser });
    expect(await s.ensureReady(['tsx'])).toEqual([]);
    expect(r.dirs).toEqual([given]);
  });

  it('a relative or empty folder is refused, never resolved against the cwd (I10)', async () => {
    // The cwd holds the addon at the relative path, so resolving it there would load it.
    const cwd = folder('cwd');
    mkdirSync(join(cwd, 'rel'));
    copyFileSync(BUILT, join(cwd, 'rel', ADDON));
    const before = process.cwd();
    process.chdir(cwd);
    try {
      const relative = await make({ runtimeDir: 'rel' }).ensureReady(['python']);
      const empty = await make({ runtimeDir: '' }).ensureReady(['python']);
      expect([relative, empty]).toEqual([
        unavailable(expect.stringContaining("absolute path, got 'rel'")),
        unavailable(expect.stringContaining("absolute path, got ''")),
      ]);
    } finally {
      process.chdir(before);
    }
  });

  it('a folder without the addon is runtime-unavailable naming the file, for parse too: nothing else is tried', async () => {
    const empty = folder('empty');
    const errors = await make({ runtimeDir: empty }).ensureReady(['python']);
    expect(errors).toEqual(unavailable(expect.stringContaining(join(empty, ADDON))));
    const parsed = await make({ runtimeDir: empty }).parse({ key: wp('a.py'), text: 'x = 1\n' });
    expect(parsed).toEqual({
      ok: false,
      error: {
        code: 'runtime-unavailable',
        key: 'a.py',
        message: expect.stringContaining(join(empty, ADDON)),
      },
    });
  });

  it('the same service parses once the addon is there: a failed load is not memoised (I15)', async () => {
    const later = folder('later');
    const service = make({ runtimeDir: later });
    expect(await service.ensureReady(['python'])).toEqual(
      unavailable(expect.stringContaining(join(later, ADDON))),
    );
    copyFileSync(BUILT, join(later, ADDON));
    const parsed = await service.parse({ key: wp('a.py'), text: 'x = 1\n' });
    expect(parsed.ok && [parsed.handle.rootType, parsed.handle.hasError]).toEqual([
      'module',
      false,
    ]);
    expect(service.provenance().map((p) => p.origin)).toEqual([join(later, ADDON)]);
    if (parsed.ok) parsed.handle.release();
  });
});
