// A ty release of our own (sprint 15D): archives built byte by byte, so they may name what no tar or zip
// program would, and a local server that sends them. Nothing here reaches the internet.
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { deflateRawSync, gzipSync } from 'node:zlib';
import type { TyBuild } from '../../src/ty/release';

export interface Entry {
  readonly name: string;
  readonly body?: Uint8Array;
  /** tar: the header's type flag, '0' a file (default), '5' a folder, '2' a symbolic link. */
  readonly type?: string;
  readonly link?: string;
  /** zip: what the directory adds to the entry. */
  readonly extra?: string;
  readonly comment?: string;
}

export const sha256 = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

export function tarGz(entries: readonly Entry[]): Buffer {
  const blocks: Uint8Array[] = [];
  for (const { name, body = new Uint8Array(), type = '0', link = '' } of entries) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 'latin1');
    header.write('0000755\0', 100);
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write('        ', 148);
    header.write(type, 156);
    header.write(link, 157);
    header.write('ustar\u000000', 257);
    const sum = header.reduce((all, byte) => all + byte, 0);
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

export function zip(entries: readonly Entry[], stored = false): Buffer {
  const files: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let at = 0;
  for (const { name, body = new Uint8Array(), extra = '', comment = '' } of entries) {
    const packed = stored ? body : deflateRawSync(body);
    const path = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(path.length, 26);
    // An extra field here that the directory has not: a reader must take each length where it stands.
    local.writeUInt16LE(4, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(body.length, 24);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt16LE(comment.length, 32);
    central.writeUInt32LE(at, 42);
    files.push(local, path, Buffer.alloc(4), packed);
    directory.push(central, path, Buffer.from(extra + comment));
    at += 30 + path.length + 4 + packed.length;
  }
  const size = directory.reduce((all, { length }) => all + length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...files, ...directory, end]);
}

/** A program that says it is ty `version`; `more` lines run first. */
export const tyProgram = (version = '1.5.0', more = ''): Buffer =>
  Buffer.from(`#!/bin/sh\n${more}\necho "ty ${version}"\n`);

/** `archive`, pinned as it is; `program` is what the pin says is in it. */
export const pinned = (name: string, archive: Uint8Array, program: Uint8Array): TyBuild => ({
  name,
  bytes: archive.length,
  sha256: sha256(archive),
  program: sha256(program),
});

const NAME = 'x86_64-unknown-linux-gnu.tar.gz';
/** A release of one build that holds `program`, as the real ones hold theirs. */
export function release(program: Uint8Array = tyProgram()): { archive: Buffer; build: TyBuild } {
  const archive = tarGz([
    { name: 'ty-x86_64-unknown-linux-gnu/', type: '5' },
    { name: 'ty-x86_64-unknown-linux-gnu/ty', body: program },
  ]);
  return { archive, build: pinned(NAME, archive, program) };
}

type Answer = (request: IncomingMessage, response: ServerResponse) => void;

/** A server on this machine; `asked` holds each request it got, `close` ends its connections too. */
export async function serve(answer: Answer): Promise<{
  readonly url: string;
  readonly asked: IncomingMessage[];
  readonly close: () => Promise<void>;
}> {
  const asked: IncomingMessage[] = [];
  const server = createServer((request, response) => {
    asked.push(request);
    answer(request, response);
  });
  // A proxy is asked with CONNECT for an https address: recorded, and refused.
  server.on('connect', (request: IncomingMessage, socket) => {
    asked.push(request);
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server's address
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    asked,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export const sends =
  (body: Uint8Array, status = 200): Answer =>
  (_request, response) => {
    response.writeHead(status).end(body);
  };
