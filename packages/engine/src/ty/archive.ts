// Takes one file out of a release archive with node's zlib alone (sprint 15D). REAL. The archive's sha256 is
// checked before it comes here, so what is not read is refused, never repaired.
import { promisify } from 'node:util';
import { gunzip, inflateRaw } from 'node:zlib';

const TAR_BLOCK = 512;

/** The regular file `name` of a tar, by its header's own name field (at most 100 bytes). */
function inTar(tar: Buffer, name: string): Buffer | undefined {
  for (let at = 0; at + TAR_BLOCK <= tar.length;) {
    const field = (from: number, to: number): string =>
      tar.toString('latin1', at + from, at + to).replace(/\0.*$/s, '');
    const size = Number.parseInt(field(124, 136), 8);
    // The two empty blocks at the end have no size.
    if (Number.isNaN(size)) return undefined;
    const data = at + TAR_BLOCK;
    if (field(0, 100) === name && /^0?$/.test(field(156, 157))) {
      return data + size <= tar.length ? tar.subarray(data, data + size) : undefined;
    }
    at = data + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
  }
  return undefined;
}

/** The file `name` of a zip, by its central directory; stored or deflated. */
async function inZip(zip: Buffer, name: string): Promise<Buffer | undefined> {
  const end = zip.lastIndexOf('PK\u0005\u0006', undefined, 'latin1');
  if (end < 0) return undefined;
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
    const nameEnd = at + 46 + zip.readUInt16LE(at + 28);
    if (zip.toString('utf8', at + 46, nameEnd) === name) {
      const local = zip.readUInt32LE(at + 42);
      const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const packed = zip.subarray(data, data + zip.readUInt32LE(at + 20));
      return zip.readUInt16LE(at + 10) === 0 ? packed : promisify(inflateRaw)(packed);
    }
    at = nameEnd + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return undefined;
}

/**
 * The bytes of ty in the archive `ty-<archiveName>`: the file named exactly `ty.exe` in a `.zip`,
 * `ty-<target>/ty` in a `.tar.gz`. undefined: it holds no such file. No other entry is read, whatever its
 * path is, and nothing is written.
 */
export async function fileInArchive(
  archive: Buffer,
  archiveName: string,
): Promise<Buffer | undefined> {
  if (archiveName.endsWith('.zip')) return inZip(archive, 'ty.exe');
  const target = archiveName.slice(0, -'.tar.gz'.length);
  return inTar(await promisify(gunzip)(archive), `ty-${target}/ty`);
}
