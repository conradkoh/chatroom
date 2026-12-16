import type { AgentInfo } from '@opencode/client';
import { describe, it, expect } from 'vitest';

import { isUsableAgent, selectAgent } from './select-agent';

const createAgent = (
  name: string,
  mode: 'subagent' | 'primary' | 'all',
  hidden = false
): AgentInfo =>
  ({
    id: name,
    name,
    mode,
    hidden,
    request: {},
    permissions: [],
  }) as unknown as AgentInfo;

describe('isUsableAgent', () => {
  it.each([
    { label: 'a visible primary agent', mode: 'primary' as const, hidden: false, usable: true },
    { label: 'a visible "all" agent', mode: 'all' as const, hidden: false, usable: true },
    { label: 'a subagent', mode: 'subagent' as const, hidden: false, usable: false },
    { label: 'a hidden primary agent', mode: 'primary' as const, hidden: true, usable: false },
  ])('returns $usable for $label', ({ mode, hidden, usable }) => {
    expect(isUsableAgent(createAgent('build', mode, hidden))).toBe(usable);
  });
});

describe('selectAgent', () => {
  it('returns the build agent when present among primaries', () => {
    const agents = [createAgent('planner', 'primary'), createAgent('build', 'primary')];
    const result = selectAgent(agents);
    expect(result.name).toBe('build');
  });

  it('returns the first primary when build is absent', () => {
    const agents = [createAgent('planner', 'primary'), createAgent('other', 'primary')];
    const result = selectAgent(agents);
    expect(result.name).toBe('planner');
  });

  it('filters out mode === subagent entries even if named build', () => {
    const agents = [createAgent('build', 'subagent'), createAgent('planner', 'primary')];
    const result = selectAgent(agents);
    expect(result.name).toBe('planner');
  });

  it('filters out hidden maintenance agents', () => {
    const agents = [createAgent('title', 'primary', true), createAgent('planner', 'primary')];
    const result = selectAgent(agents);
    expect(result.name).toBe('planner');
  });

  it('throws when the list is empty', () => {
    expect(() => selectAgent([])).toThrow(
      'No usable opencode agent available (server returned 0 non-subagent agents)'
    );
  });

  it('throws when the list contains only subagents', () => {
    const agents = [createAgent('build', 'subagent'), createAgent('helper', 'subagent')];
    expect(() => selectAgent(agents)).toThrow(
      'No usable opencode agent available (server returned 0 non-subagent agents)'
    );
  });
});
