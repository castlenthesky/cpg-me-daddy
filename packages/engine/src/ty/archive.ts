// Takes one file out of a release archive with node's zlib alone (sprint 15D). SEAT.

/**
 * The bytes of ty in the archive `ty-<archiveName>`: the file named exactly `ty.exe` in a `.zip`,
 * `ty-<target>/ty` in a `.tar.gz`. undefined: it holds no such file. No other entry is read, whatever its
 * path is, and nothing is written.
 */
export function fileInArchive(_archive: Buffer, _archiveName: string): Promise<Buffer | undefined> {
  return Promise.reject(new Error('SEAT: fileInArchive (sprint 15D)'));
}
