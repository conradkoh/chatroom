/**
 * Upload URL guard tests.
 *
 * The guard is pure: every case calls the public function with an explicit backend URL and a
 * rejecting factory, so the test observes the message and the exact error instance thrown.
 */

import { describe, expect, test } from 'vitest';

import { assertUploadUrlAllowed } from './upload-url-guard.js';

class TestRejectedUrlError extends Error {}

const mk = (message: string): Error => new TestRejectedUrlError(message);

describe('assertUploadUrlAllowed', () => {
  test('accepts the production Convex site origin paired with the cloud backend', () => {
    expect(() =>
      assertUploadUrlAllowed('https://a.convex.site/x', 'https://a.convex.cloud', mk)
    ).not.toThrow();
  });

  test('accepts the local Convex site port next to the loopback backend port', () => {
    expect(() =>
      assertUploadUrlAllowed('http://127.0.0.1:3211/x', 'http://127.0.0.1:3210', mk)
    ).not.toThrow();
  });

  test('rejects a foreign origin', () => {
    expect(() =>
      assertUploadUrlAllowed('https://evil.example/x', 'https://a.convex.cloud', mk)
    ).toThrow(/does not match the configured backend/);
  });

  test('rejects plaintext uploads outside loopback', () => {
    expect(() =>
      assertUploadUrlAllowed('http://example.com/x', 'https://a.convex.cloud', mk)
    ).toThrow(/must use HTTPS/);
  });

  test('rejects a URL that cannot be parsed', () => {
    expect(() => assertUploadUrlAllowed('not a url', 'https://a.convex.cloud', mk)).toThrow(
      /not a valid URL/
    );
  });

  test('throws the error built by the caller-supplied factory', () => {
    expect(() =>
      assertUploadUrlAllowed('https://evil.example/x', 'https://a.convex.cloud', mk)
    ).toThrow(TestRejectedUrlError);
  });

  test('accepts the explicit deployment site origin for a custom-domain backend', () => {
    expect(() =>
      assertUploadUrlAllowed(
        'https://chatroom-cloud.convex.site/chatroom/file-attachments/upload',
        'https://chatroom-cloud.duskfare.com',
        mk,
        { allowedOrigin: 'https://chatroom-cloud.convex.site' }
      )
    ).not.toThrow();
  });

  test('refuses a different site origin when only one is declared', () => {
    expect(() =>
      assertUploadUrlAllowed(
        'https://other-deployment.convex.site/chatroom/file-attachments/upload',
        'https://chatroom-cloud.duskfare.com',
        mk,
        { allowedOrigin: 'https://chatroom-cloud.convex.site' }
      )
    ).toThrow(/does not match the configured backend/);
  });

  test('refuses an origin that only ends with the declared origin', () => {
    expect(() =>
      assertUploadUrlAllowed(
        'https://chatroom-cloud.convex.site.evil.example/chatroom/file-attachments/upload',
        'https://chatroom-cloud.duskfare.com',
        mk,
        { allowedOrigin: 'https://chatroom-cloud.convex.site' }
      )
    ).toThrow(/does not match the configured backend/);
  });

  test('refuses a malformed explicit origin', () => {
    expect(() =>
      assertUploadUrlAllowed(
        'https://chatroom-cloud.convex.site/chatroom/file-attachments/upload',
        'https://chatroom-cloud.duskfare.com',
        mk,
        { allowedOrigin: 'not a url' }
      )
    ).toThrow(/Allowed upload origin is not a valid URL/);
  });

  test('refuses plaintext even when it matches the explicit origin', () => {
    expect(() =>
      assertUploadUrlAllowed('http://evil.example/x', 'https://chatroom-cloud.duskfare.com', mk, {
        allowedOrigin: 'http://evil.example',
      })
    ).toThrow(/must use HTTPS/);
  });

  test.each(['', undefined])(
    'falls back to the current rules when the explicit origin is %j',
    (allowedOrigin) => {
      expect(() =>
        assertUploadUrlAllowed(
          'https://chatroom-cloud.convex.site/chatroom/file-attachments/upload',
          'https://chatroom-cloud.duskfare.com',
          mk,
          { allowedOrigin }
        )
      ).toThrow(/does not match the configured backend/);
    }
  );
});
