import { describe, expect, test } from 'vitest';

import {
  TASK_SYNC_FAILURE_ERROR_MAX_LENGTH,
  summarizeSyncFailureError,
} from './sync-failure-summary.js';

describe('summarizeSyncFailureError', () => {
  test('keeps the error name and message', () => {
    expect(summarizeSyncFailureError(new TypeError('send failed'))).toBe('TypeError: send failed');
  });

  test('removes a session id and a URL', () => {
    const error = new Error(
      'request failed session_id=session-abc https://chatroom.convex.cloud/api/mutation'
    );

    expect(summarizeSyncFailureError(error, ['session-abc'])).toBe(
      'Error: request failed session_id=[redacted] [url]'
    );
  });

  test('removes every URL scheme and ignores empty secrets', () => {
    const error = 'connect ECONNREFUSED to http://127.0.0.1:3210 and wss://example.test/ws';

    expect(summarizeSyncFailureError(error, [''])).toBe('connect ECONNREFUSED to [url] and [url]');
  });

  test('collapses whitespace', () => {
    expect(summarizeSyncFailureError('line one\n\t  line two\n')).toBe('line one line two');
  });

  test('caps the summary at 500 characters and marks the cut', () => {
    const summary = summarizeSyncFailureError('Error: ' + 'x'.repeat(600));

    expect(summary).toHaveLength(TASK_SYNC_FAILURE_ERROR_MAX_LENGTH);
    expect(summary.endsWith('…')).toBe(true);
  });

  test('keeps a 500-character summary unchanged', () => {
    const text = 'y'.repeat(TASK_SYNC_FAILURE_ERROR_MAX_LENGTH);

    expect(summarizeSyncFailureError(text)).toBe(text);
  });

  test('returns Unknown error for an unknown value or an empty message', () => {
    expect(summarizeSyncFailureError({ code: 500 })).toBe('Unknown error');
    expect(summarizeSyncFailureError(new Error('   '))).toBe('Error:');
    expect(summarizeSyncFailureError('   ')).toBe('Unknown error');
  });
});
