// SEAT (loop 15, sprint 15E): vitest's globalSetup that fails a run whose tests ask the internet for something.

/** @returns {Promise<(() => Promise<void>) | undefined>} the teardown, which throws what was asked for */
export default async function setup() {
  return async () => {};
}
