/**
 * view-template Unit Tests
 *
 * The command is unauthenticated. Each case passes a fake CliTemplateBackend:
 * an `ok` backend proves the printed text is the backend text, and a rejecting
 * backend proves the bundled renderer keeps the pair errors exact.
 */

import { viewHandoffTemplate as renderHandoffTemplate } from '@workspace/backend/prompts/cli/handoff/view-template.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { printHandoffViewTemplate } from './view-template.js';
import type { CliTemplateBackend } from '../../infrastructure/templates/index.js';

let exitSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

const contract = { contractVersion: 1 } as const;

/** A backend that returns the given text. */
function backendReturning(text: string): CliTemplateBackend {
  return { fetchTemplate: async () => ({ ...contract, status: 'ok', text }) };
}

/** A backend that cannot be reached, so the bundled renderer runs. */
const offlineBackend: CliTemplateBackend = {
  fetchTemplate: async () => {
    throw new Error('connect ECONNREFUSED');
  },
};

beforeEach(() => {
  delete process.env.CHATROOM_TEMPLATE_SOURCE;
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
  it('prints the text returned by the backend', async () => {
    await printHandoffViewTemplate({
      from: 'planner',
      to: 'builder',
      mode: 'code',
      teamId: 'duo',
      backend: backendReturning('# backend handoff template'),
    });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toBe('# backend handoff template');
    expect(getErrorOutput()).toBe('');
  });

  it('prints the duo planner → builder delegation brief from the bundled renderer', async () => {
    const bundled = renderHandoffTemplate({
      from: 'planner',
      to: 'builder',
      mode: 'code',
      teamId: 'duo',
    });

    await printHandoffViewTemplate({
      from: 'planner',
      to: 'builder',
      mode: 'code',
      teamId: 'duo',
      backend: offlineBackend,
    });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toBe(bundled);
    expect(getLogOutput()).toContain('Delegation Brief');
    expect(getErrorOutput()).toContain('Using the bundled template');
  });

  it('works without mode and ignores any legacy mode value', async () => {
    const text = renderHandoffTemplate({ from: 'planner', to: 'user', teamId: 'duo' });
    const backend = backendReturning(text);

    await printHandoffViewTemplate({ from: 'planner', to: 'user', teamId: 'duo', backend });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toContain('concise response the user should see');
    expect(getErrorOutput()).toBe('');

    await printHandoffViewTemplate({
      from: 'planner',
      to: 'user',
      mode: 'anything',
      teamId: 'duo',
      backend,
    });
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('errors when --to is missing', async () => {
    await printHandoffViewTemplate({ from: 'planner', teamId: 'duo', backend: offlineBackend });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getErrorOutput()).toContain(
      '❌ handoff view-template requires both --from and --to (missing: --to).'
    );
    expect(getErrorOutput()).toContain('Example: chatroom handoff view-template');
  });

  it('errors with legacy flags and the rewritten pair command', async () => {
    await printHandoffViewTemplate({
      legacyRole: 'planner',
      legacyNextRole: 'builder',
      teamId: 'duo',
      backend: offlineBackend,
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getErrorOutput()).toContain('no longer accepts --role/--next-role');
    expect(getErrorOutput()).toContain('--from="planner" --to="builder" --team-id="duo"');
  });

  it('errors with nonzero exit for an unknown team', async () => {
    await printHandoffViewTemplate({
      from: 'planner',
      to: 'builder',
      mode: 'code',
      teamId: 'tri',
      backend: offlineBackend,
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getErrorOutput()).toContain(
      'Unknown team "tri". Known teams: duo, solo, trio, trio-v2.'
    );
  });

  it('prints the free-form notice and exits zero for the trio-v2 refine return', async () => {
    await printHandoffViewTemplate({
      from: 'refine',
      to: 'coordinator',
      teamId: 'trio-v2',
      backend: backendReturning(
        'No handoff template for "refine" → "coordinator" in team "trio-v2".'
      ),
    });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toBe(
      'No handoff template for "refine" → "coordinator" in team "trio-v2".'
    );
    expect(getErrorOutput()).toBe('');
  });

  it('rejects coordinator → builder in the trio team and lists valid recipients', async () => {
    await printHandoffViewTemplate({
      from: 'coordinator',
      to: 'builder',
      mode: 'code',
      teamId: 'trio',
      backend: offlineBackend,
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    const output = getErrorOutput();
    expect(output).toContain('No handoff template for "coordinator" → "builder" in team "trio"');
    expect(output).toContain('Valid recipients for "coordinator"');
  });

  it('prints the backend message and exits 1 for an invalid response', async () => {
    await printHandoffViewTemplate({
      from: 'planner',
      to: 'builder',
      teamId: 'duo',
      backend: {
        fetchTemplate: async () => ({
          ...contract,
          status: 'invalid',
          code: 'UNKNOWN_TEAM',
          message: 'Backend refused: the team does not exist.',
        }),
      },
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getErrorOutput()).toContain('Backend refused: the team does not exist.');
    expect(getErrorOutput()).not.toContain('Using the bundled template');
  });
});
