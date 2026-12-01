import { describe, expect, it } from 'bun:test';

import { updatesMaster } from './push-target';

const line = (localRef: string, remoteRef: string) =>
  `${localRef} 1111111111111111111111111111111111111111 ${remoteRef} 2222222222222222222222222222222222222222`;

describe('updatesMaster', () => {
  it('returns true for a push that updates master', () => {
    expect(updatesMaster(line('refs/heads/master', 'refs/heads/master'))).toBe(true);
  });

  it('returns false for a branch push', () => {
    expect(updatesMaster(line('refs/heads/feat/x', 'refs/heads/feat/x'))).toBe(false);
  });

  it('returns true when a branch and master are pushed together', () => {
    const input = [
      line('refs/heads/feat/x', 'refs/heads/feat/x'),
      line('refs/heads/master', 'refs/heads/master'),
    ].join('\n');

    expect(updatesMaster(input)).toBe(true);
  });

  it('returns false for a tag push', () => {
    expect(updatesMaster(line('refs/tags/v1.0.0', 'refs/tags/v1.0.0'))).toBe(false);
  });

  it('ignores blank lines and trailing newlines', () => {
    expect(updatesMaster('')).toBe(false);
    expect(updatesMaster(`\n\n${line('refs/heads/master', 'refs/heads/master')}\n`)).toBe(true);
  });

  it('returns false for a branch whose name merely contains master', () => {
    expect(updatesMaster(line('refs/heads/feat/master-fix', 'refs/heads/feat/master-fix'))).toBe(
      false
    );
  });
});
