import { describe, expect, it } from 'vitest';

import { machineCommandPayloadValidator } from './machine-command';

function literalValues(validator: { members: readonly { value: string }[] }): string[] {
  return validator.members.map((member) => member.value);
}

function localActionFields(): Record<string, any> {
  const members = (machineCommandPayloadValidator as unknown as { members: Record<string, any>[] })
    .members;
  const member = members.find(
    (candidate) => candidate.fields?.type?.value === 'daemon.localAction'
  );
  if (!member) throw new Error('daemon.localAction validator member not found');
  return member.fields;
}

describe('machineCommandPayloadValidator daemon.localAction', () => {
  it('accepts open-ai-gateway alongside the other local actions', () => {
    const actionValues = literalValues(localActionFields().action);

    expect(actionValues).toContain('open-ai-gateway');
    expect(actionValues).toEqual([
      'open-vscode',
      'open-finder',
      'open-github-desktop',
      'open-cursor',
      'open-daemon-logs',
      'open-ai-gateway',
      'git-discard-file',
      'git-discard-all',
      'git-pull',
      'git-push',
      'git-sync',
      'reveal-in-finder',
    ]);
  });

  it('rejects unknown local actions', () => {
    const actionValues = literalValues(localActionFields().action);

    expect(actionValues).not.toContain('open-gateway');
    expect(actionValues).not.toContain('manage-ai-gateway');
  });

  it('keeps workingDir required and chatroomId optional', () => {
    const fields = localActionFields();

    expect(fields.workingDir.isOptional).toBe('required');
    expect(fields.chatroomId.isOptional).toBe('optional');
    expect(fields.filePath.isOptional).toBe('optional');
  });
});
