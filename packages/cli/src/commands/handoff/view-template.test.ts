/**
 * view-template Unit Tests
 *
 * The command is fully local (no auth, no Convex), so tests assert the pair
 * template output and the exact pair-resolution errors from the backend.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { printHandoffViewTemplate } from './view-template.js';

let exitSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function getLogOutput(): string {
  return logSpy.mock.calls.map((call: unknown[]) => (call as string[]).join(' ')).join('\n');
}

function getErrorOutput(): string {
  return errorSpy.mock.calls.map((call: unknown[]) => (call as string[]).join(' ')).join('\n');
}

describe('handoff view-template', () => {
  it('prints the duo planner → builder delegation brief', () => {
    printHandoffViewTemplate({ from: 'planner', to: 'builder', mode: 'code', teamId: 'duo' });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toContain('Delegation Brief');
  });

  it('works without mode and ignores any legacy mode value', () => {
    printHandoffViewTemplate({ from: 'planner', to: 'user', teamId: 'duo' });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toContain('concise response the user should see');
    expect(getErrorOutput()).toBe('');
    printHandoffViewTemplate({ from: 'planner', to: 'user', mode: 'anything', teamId: 'duo' });
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('errors when --to is missing', () => {
    printHandoffViewTemplate({ from: 'planner', teamId: 'duo' });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getErrorOutput()).toContain(
      '❌ handoff view-template requires both --from and --to (missing: --to).'
    );
    expect(getErrorOutput()).toContain('Example: chatroom handoff view-template');
  });

  it('errors with legacy flags and the rewritten pair command', () => {
    printHandoffViewTemplate({
      legacyRole: 'planner',
      legacyNextRole: 'builder',
      teamId: 'duo',
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getErrorOutput()).toContain('no longer accepts --role/--next-role');
    expect(getErrorOutput()).toContain('--from="planner" --to="builder" --team-id="duo"');
  });

  it('errors with nonzero exit for an unknown team', () => {
    printHandoffViewTemplate({ from: 'planner', to: 'builder', mode: 'code', teamId: 'tri' });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getErrorOutput()).toContain(
      'Unknown team "tri". Known teams: duo, solo, trio, trio-v2.'
    );
  });

  it('prints the free-form notice and exits zero for the trio-v2 refine return', () => {
    printHandoffViewTemplate({ from: 'refine', to: 'coordinator', teamId: 'trio-v2' });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toBe(
      'No handoff template for "refine" → "coordinator" in team "trio-v2".'
    );
    expect(getErrorOutput()).toBe('');
  });

  it('rejects coordinator → builder in the trio team and lists valid recipients', () => {
    printHandoffViewTemplate({ from: 'coordinator', to: 'builder', mode: 'code', teamId: 'trio' });

    expect(exitSpy).toHaveBeenCalledWith(1);
    const output = getErrorOutput();
    expect(output).toContain('No handoff template for "coordinator" → "builder" in team "trio"');
    expect(output).toContain('Valid recipients for "coordinator"');
  });
});
