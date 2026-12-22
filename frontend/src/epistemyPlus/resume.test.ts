import { describe, it, expect } from 'vitest';
import { chunksToReupload, allChunksSafe } from './resume';

describe('device-first recording — resume reconciliation', () => {
  it('re-uploads only the locally-held chunks the server lacks, ascending', () => {
    // server acked 0,1,4; device holds 0..5 → re-send 2,3,5.
    expect(chunksToReupload([0, 1, 4], [0, 1, 2, 3, 4, 5])).toEqual([2, 3, 5]);
  });

  it('nothing to re-upload when the server already has everything', () => {
    expect(chunksToReupload([0, 1, 2], [0, 1, 2])).toEqual([]);
    expect(allChunksSafe([0, 1, 2], [0, 1, 2])).toBe(true);
  });

  it('a gap means not yet safe', () => {
    expect(allChunksSafe([0, 2], [0, 1, 2])).toBe(false);
    expect(chunksToReupload([0, 2], [0, 1, 2])).toEqual([1]);
  });

  it('dedupes and ignores order of device chunks', () => {
    expect(chunksToReupload([], [3, 1, 1, 0, 2])).toEqual([0, 1, 2, 3]);
  });
});
