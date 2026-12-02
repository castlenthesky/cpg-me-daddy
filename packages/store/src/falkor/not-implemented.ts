// The one error a SEAT stub throws in the FalkorDB tier (CLAUDE.md: never present a SEAT as working).
// REAL. Builders delete their uses as they fill the stubs; the file goes when the last one does.

export function notImplemented(story: string, what: string): Error {
  // REAL
  return new Error(`not yet implemented (${story}): ${what}`);
}
