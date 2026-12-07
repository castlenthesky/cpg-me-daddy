// BMO-173 (owner decision 337d, controller decision 337 C2): typescript and tsx are compiled from
// tree-sitter-typescript-next 0.25.4, and their dev-only wasm oracle is that tag's GitHub release
// assets, vendored gzipped under packages/parse/wasm with a provenance note. Every expected value
// here is the owner's approved pin, written down from the release and the S1 checkpoint (section 7:
// the release digests GitHub publishes, the tag's commit, the crates.io checksum), never read back
// from the files under test.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { BUILTIN_LANGUAGES } from './registry';

const PARSE = join(__dirname, '..');
const VENDORED = join(PARSE, 'wasm');
const RELEASE = 'https://github.com/inth3shadows/tree-sitter-typescript/releases/download/v0.25.4';
const TS_SHA256 = 'e0649bce449e43192ead488201e2f2365b11de9f594fbefab4c0d2948eeafa71';
const TSX_SHA256 = 'be5b074eeb0cf1297a9492134392f6286471b7b82cbd4311c4fe70c21d69d77f';
const CRATE_CHECKSUM = '6e3c287bb3ab315045615d238aa4e0f6cbd344deb3ee0f3ec96024393e03dd95';

interface VendoredFile {
  readonly file: string;
  readonly url: string;
  readonly sha256: string;
}
interface Provenance {
  readonly repository: string;
  readonly tag: string;
  readonly commit: string;
  readonly crate: { readonly name: string; readonly version: string; readonly checksum: string };
  readonly license: { readonly spdx: string; readonly file: string };
  readonly files: readonly VendoredFile[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
/** The provenance note, checked for the keys this test reads. */
function readProvenance(): Provenance {
  const parsed: unknown = JSON.parse(readFileSync(join(VENDORED, 'provenance.json'), 'utf8'));
  const ok =
    isRecord(parsed) &&
    isRecord(parsed.crate) &&
    isRecord(parsed.license) &&
    Array.isArray(parsed.files) &&
    parsed.files.every(
      (f: unknown) =>
        isRecord(f) &&
        typeof f.file === 'string' &&
        typeof f.url === 'string' &&
        typeof f.sha256 === 'string',
    );
  if (!ok) throw new Error('provenance.json lacks a key this test reads');
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked just above
  return parsed as unknown as Provenance;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('the vendored typescript and tsx wasm (decision 337d)', () => {
  it('names the release, the tag, its commit and the crate with its checksum', () => {
    const p = readProvenance();
    expect([p.repository, p.tag, p.commit, p.crate, p.license]).toEqual([
      'https://github.com/inth3shadows/tree-sitter-typescript',
      'v0.25.4',
      'ce790321ab2022d618a02a802d18107ceecfce91',
      { name: 'tree-sitter-typescript-next', version: '0.25.4', checksum: CRATE_CHECKSUM },
      { spdx: 'MIT', file: 'LICENSE-tree-sitter-typescript-next' },
    ]);
    expect(p.files.map((f) => [f.file, f.url, f.sha256])).toEqual([
      ['tree-sitter-typescript.wasm.gz', `${RELEASE}/tree-sitter-typescript.wasm`, TS_SHA256],
      ['tree-sitter-tsx.wasm.gz', `${RELEASE}/tree-sitter-tsx.wasm`, TSX_SHA256],
    ]);
  });

  it('each file, gunzipped, is the release asset byte for byte (its raw sha256)', () => {
    const got = ['tree-sitter-typescript.wasm.gz', 'tree-sitter-tsx.wasm.gz'].map((f) =>
      sha256(gunzipSync(readFileSync(join(VENDORED, f)))),
    );
    expect(got).toEqual([TS_SHA256, TSX_SHA256]);
  });

  it('ships the MIT licence the release carries, beside the files', () => {
    const text = readFileSync(join(VENDORED, 'LICENSE-tree-sitter-typescript-next'), 'utf8');
    expect([
      text.startsWith('The MIT License (MIT)\n'),
      text.includes('Copyright (c) 2017 Max Brunsfeld'),
      text.includes('Permission is hereby granted, free of charge'),
    ]).toEqual([true, true, true]);
  });

  it("is what the typescript and tsx registrations' grammar refs name; python and javascript keep @vscode/tree-sitter-wasm", () => {
    expect(BUILTIN_LANGUAGES.map((r) => [r.id, r.grammar.packageName, r.grammar.wasmFile])).toEqual(
      [
        ['python', '@vscode/tree-sitter-wasm', 'tree-sitter-python.wasm'],
        ['typescript', '@cpg/parse', 'tree-sitter-typescript.wasm.gz'],
        ['tsx', '@cpg/parse', 'tree-sitter-tsx.wasm.gz'],
        ['javascript', '@vscode/tree-sitter-wasm', 'tree-sitter-javascript.wasm'],
      ],
    );
  });

  it('is never published: the package ships dist only', () => {
    const pkg: unknown = JSON.parse(readFileSync(join(PARSE, 'package.json'), 'utf8'));
    expect(isRecord(pkg) ? pkg.files : undefined).toEqual(['dist', '!dist/.tsbuildinfo']);
  });
});

describe('the crate compiled in is the same release (decision 337d: an exact pin)', () => {
  it('Cargo.toml pins tree-sitter-typescript-next =0.25.4 and no longer tree-sitter-typescript', () => {
    const toml = readFileSync(join(PARSE, 'native/Cargo.toml'), 'utf8');
    expect([
      /^tree-sitter-typescript-next = "=0\.25\.4"$/m.test(toml),
      /^tree-sitter-typescript = /m.test(toml),
    ]).toEqual([true, false]);
  });

  it("Cargo.lock holds that crate at 0.25.4 with crates.io's checksum, and no other typescript grammar", () => {
    const lock = readFileSync(join(PARSE, 'native/Cargo.lock'), 'utf8');
    const packages = lock
      .split('[[package]]')
      .filter((block) => /^name = "tree-sitter-typescript/m.test(block))
      .map((block) => [
        /^name = "([^"]+)"$/m.exec(block)?.[1],
        /^version = "([^"]+)"$/m.exec(block)?.[1],
        /^checksum = "([^"]+)"$/m.exec(block)?.[1],
      ]);
    expect(packages).toEqual([['tree-sitter-typescript-next', '0.25.4', CRATE_CHECKSUM]]);
  });
});
