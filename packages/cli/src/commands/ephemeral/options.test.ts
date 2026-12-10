import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { containerCreate } from './container-create.js';
import { containerList } from './container-list.js';
import { parseFormat, parseType } from './options.js';

class ExitSignal extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${String(code)}`);
  }
}

function trapExit(): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ExitSignal(code);
  }) as never);
}

async function exitedWith(action: () => Promise<void>): Promise<number | undefined> {
  try {
    await action();
  } catch (error) {
    if (error instanceof ExitSignal) return error.code;
    throw error;
  }
  throw new Error('The command did not exit');
}

describe('ephemeral option parsers', () => {
  let errors: string[];
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errors = [];
    exitSpy = trapExit();
    errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });
  });

  afterEach(() => {
    exitSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('accepts the two formats and rejects any other value with exit 1', async () => {
    expect(parseFormat('text')).toBe('text');
    expect(parseFormat('json')).toBe('json');

    expect(await exitedWith(() => containerList({ format: 'yaml' }))).toBe(1);
    expect(errors.join('\n')).toContain('Invalid --format');
    expect(errors.join('\n')).toContain('Got: yaml');
    expect(errors.join('\n')).toContain('Expected: text, json');
  });

  it('accepts docker and rejects another type with exit 1', async () => {
    expect(parseType('docker')).toBe('docker');

    expect(await exitedWith(() => containerCreate({ type: 'podman', format: 'text' }))).toBe(1);
    expect(errors.join('\n')).toContain('Invalid --type');
    expect(errors.join('\n')).toContain('Got: podman');
    expect(errors.join('\n')).toContain('Expected: docker');
  });

  it('rejects an invalid format before it contacts the daemon', async () => {
    expect(await exitedWith(() => containerCreate({ type: 'docker', format: 'xml' }))).toBe(1);
    expect(errors.join('\n')).toContain('Invalid --format');
  });
});
