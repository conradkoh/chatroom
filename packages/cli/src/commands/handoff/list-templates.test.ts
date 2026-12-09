/**
 * list-templates Unit Tests
 *
 * The command is unauthenticated. Each case passes a fake CliTemplateBackend:
 * an `ok` backend proves the printed text is the backend text, and a rejecting
 * backend proves the bundled renderer keeps the pair errors exact.
 */

import { listHandoffTemplatesCommand as renderListTemplates } from '@workspace/backend/prompts/cli/handoff-templates/list-templates.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { printHandoffListTemplates } from './list-templates.js';
import type { CliTemplateBackend } from '../../infrastructure/templates/index.js';

let exitSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

const contract = { contractVersion: 1 } as const;

function backendReturning(text: string): CliTemplateBackend {
  return { fetchTemplate: async () => ({ ...contract, status: 'ok', text }) };
}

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

describe('handoff list-templates', () => {
  it('prints the text returned by the backend', async () => {
    await printHandoffListTemplates({
      from: 'planner',
      to: 'builder',
      mode: 'code',
      teamId: 'duo',
      backend: backendReturning('# backend list-templates'),
    });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toBe('# backend list-templates');
    expect(getErrorOutput()).toBe('');
  });

  it('prints the duo planner → builder descriptor and template body from the bundle', async () => {
    const bundled = renderListTemplates({ from: 'planner', to: 'builder', teamId: 'duo' });

    await printHandoffListTemplates({
      from: 'planner',
      to: 'builder',
      mode: 'code',
      teamId: 'duo',
      backend: offlineBackend,
    });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toBe(bundled);
    const output = getLogOutput();
    expect(output).toContain(
      'Handoff template `planner` → `builder` (team: `duo`, key: `duo:planner->builder`)'
    );
    expect(output).toContain('Send with: chatroom handoff');
    expect(output).toContain('Reply pair: `builder` → `planner`');
    expect(output).toContain('Delegation Brief');
    expect(getErrorOutput()).toContain('Using the bundled template');
  });

  it('prints Reply pair: none for the terminal user recipient', async () => {
    const backend = backendReturning(
      renderListTemplates({ from: 'planner', to: 'user', mode: 'chat', teamId: 'duo' })
    );

    await printHandoffListTemplates({
      from: 'planner',
      to: 'user',
      mode: 'chat',
      teamId: 'duo',
      backend,
    });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toContain('Reply pair: none');
  });

  it('works without mode and ignores any legacy mode value', async () => {
    const backend = backendReturning(
      renderListTemplates({ from: 'planner', to: 'user', teamId: 'duo' })
    );

    await printHandoffListTemplates({ from: 'planner', to: 'user', teamId: 'duo', backend });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toContain('Handoff template');
    expect(getErrorOutput()).toBe('');

    await printHandoffListTemplates({
      from: 'planner',
      to: 'user',
      mode: 'anything',
      teamId: 'duo',
      backend,
    });
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('errors when --to is missing', async () => {
    await printHandoffListTemplates({ from: 'planner', teamId: 'duo', backend: offlineBackend });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getErrorOutput()).toContain(
      '❌ handoff list-templates requires both --from and --to (missing: --to).'
    );
  });

  it('errors with legacy flags and the pair commands from that role', async () => {
    await printHandoffListTemplates({
      legacyRole: 'planner',
      teamId: 'duo',
      backend: offlineBackend,
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getErrorOutput()).toContain('no longer accepts --role/--next-role');
    expect(getErrorOutput()).toContain('--from="planner" --to="builder" --team-id="duo"');
  });

  it('errors with nonzero exit for an unknown team', async () => {
    await printHandoffListTemplates({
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
    const backend = backendReturning(
      renderListTemplates({ from: 'refine', to: 'coordinator', teamId: 'trio-v2' })
    );

    await printHandoffListTemplates({
      from: 'refine',
      to: 'coordinator',
      teamId: 'trio-v2',
      backend,
    });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(getLogOutput()).toContain(
      'No handoff template for "refine" → "coordinator" in team "trio-v2".'
    );
    expect(getLogOutput()).toContain(
      'Send with: chatroom handoff --chatroom-id="<chatroom-id>" --role="refine" --next-role="coordinator"'
    );
    expect(getErrorOutput()).toBe('');
  });

  it('lists the specifier pair commands for the trio team', async () => {
    await printHandoffListTemplates({
      legacyRole: 'specifier',
      teamId: 'trio',
      backend: offlineBackend,
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    const output = getErrorOutput();
    expect(output).toContain('--from="specifier" --to="coordinator" --team-id="trio"');
    expect(output).toContain('--from="specifier" --to="builder" --team-id="trio"');
  });

  it('prints the backend message and exits 1 for an invalid response', async () => {
    await printHandoffListTemplates({
      from: 'planner',
      to: 'builder',
      teamId: 'duo',
      backend: {
        fetchTemplate: async () => ({
          ...contract,
          status: 'invalid',
          code: 'UNKNOWN_PAIR',
          message: 'Backend refused: no such pair.',
        }),
      },
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getErrorOutput()).toContain('Backend refused: no such pair.');
    expect(getErrorOutput()).not.toContain('Using the bundled template');
  });
});
