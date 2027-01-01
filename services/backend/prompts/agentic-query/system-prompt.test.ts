import { describe, expect, it } from 'vitest';

import { renderAgenticQuerySystemPrompt } from './system-prompt.js';
import { WRITING_STANDARD } from '../sections/writing-standard';

describe('renderAgenticQuerySystemPrompt', () => {
  it('includes simplified prompt without role or protocol markers', () => {
    const prompt = renderAgenticQuerySystemPrompt({
      convexUrl: 'https://example.convex.cloud',
      chatroomId: 'room-1',
      queryId: 'query-1',
    });

    expect(prompt).toContain('agentic-query complete');
    expect(prompt).toContain('## Summary');
    expect(prompt).toContain('--chatroom-id=room-1');
    expect(prompt).toContain('--query-id=query-1');
    expect(prompt).toContain('CHATROOM_AGENTIC_QUERY_END');

    // Must NOT contain old role/marker patterns
    expect(prompt).not.toContain('--role');
    expect(prompt).not.toContain('workspace-agent');
    expect(prompt).not.toMatch(/<<.*---RESULT---/);
  });

  it('includes the chatroom id line once', () => {
    const prompt = renderAgenticQuerySystemPrompt({
      convexUrl: 'https://example.convex.cloud',
      chatroomId: 'room-1',
      queryId: 'query-1',
    });

    expect(prompt.split('**Chatroom ID:** `room-1`')).toHaveLength(2);
  });

  it('renders the writing standard once before the required markdown sections', () => {
    const prompt = renderAgenticQuerySystemPrompt({
      convexUrl: 'https://example.convex.cloud',
      chatroomId: 'room-1',
      queryId: 'query-1',
    });

    expect(prompt).toContain(WRITING_STANDARD);
    expect(prompt.indexOf(WRITING_STANDARD)).toBeLessThan(
      prompt.indexOf('## Required markdown sections')
    );
    expect(prompt.match(/^## Writing standard$/gm)).toHaveLength(1);

    expect(prompt).toContain('- ## Summary');
    expect(prompt).toContain('- ## Results');
    expect(prompt).toContain('- ## Grounding');
    expect(prompt).toContain('- ## Files');
  });
});
