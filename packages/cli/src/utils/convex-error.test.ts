/**
 * Unit tests for the Convex error helpers.
 *
 * `getErrorMessage` is tested in `error-message.test.ts`.
 */

import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';

import {
  getConvexErrorCode,
  getConvexErrorData,
  isFileTreeSyncDisabledError,
} from './convex-error.js';

describe('getConvexErrorData', () => {
  it('returns the object data for a ConvexError with code and message', () => {
    const data = { code: 'INVALID_PLAN', message: 'Plan does not match the plan template' };
    const error = new ConvexError(data);

    expect(getConvexErrorData(error)).toEqual(data);
  });

  it('returns undefined for a ConvexError with string data', () => {
    const error = new ConvexError('just a message');

    expect(getConvexErrorData(error)).toBeUndefined();
  });

  it('returns undefined for a plain Error', () => {
    const error = new Error('plain failure');

    expect(getConvexErrorData(error)).toBeUndefined();
  });
});

describe('ConvexError code helpers', () => {
  it('extracts a structured code from object data', () => {
    const error = new ConvexError({ code: 'FILE_TREE_SYNC_DISABLED', message: 'disabled' });

    expect(getConvexErrorCode(error)).toBe('FILE_TREE_SYNC_DISABLED');
    expect(isFileTreeSyncDisabledError(error)).toBe(true);
  });

  it('does not extract codes from string data', () => {
    const error = new ConvexError('FILE_TREE_SYNC_DISABLED');

    expect(getConvexErrorCode(error)).toBeUndefined();
    expect(isFileTreeSyncDisabledError(error)).toBe(false);
  });

  it('does not classify regular errors as disabled sync errors', () => {
    const error = new Error('FILE_TREE_SYNC_DISABLED');

    expect(getConvexErrorCode(error)).toBeUndefined();
    expect(isFileTreeSyncDisabledError(error)).toBe(false);
  });
});
