// Closes two sabotage survivors (loop 13, sprint 13L): what NullGraphStore takes from an empty MemoryStore.
// Expected values from C-STORE: a store is open or closed by itself, and a SEAT names what was asked for
// and the unit it lands with.
import { storeErrorCode } from '@cpg/store';
import { expect, it } from 'vitest';
import { createNullGraphStore } from './null-graph-store';

it('each store opens and closes by itself', async () => {
  const first = createNullGraphStore();
  const second = createNullGraphStore();
  await first.open();
  expect(await second.stats().then(() => 'open', storeErrorCode)).toBe('STORE_NOT_OPEN');
  await second.open();
  await second.close();
  expect(await first.stats()).toEqual({ nodeCount: 0, edgeCount: 0, beyondMeasuredScale: false });
});

it('the overlayWriter SEAT names the job', () => {
  expect(() => createNullGraphStore().overlayWriter('communities')).toThrow(
    'SEAT: overlayWriter(communities) lands with its first caller (U10)',
  );
});
