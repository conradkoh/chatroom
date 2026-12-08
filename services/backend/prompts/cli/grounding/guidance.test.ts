import { describe, expect, test } from 'vitest';

import { getGroundingPublishGuidance } from './guidance';
import { renderAgenticQuerySystemPrompt } from '../../agentic-query/system-prompt';

describe('getGroundingPublishGuidance', () => {
  test('explains the grounding document and prints the real publish command', () => {
    const guidance = getGroundingPublishGuidance({
      cli: 'chatroom',
      chatroomId: 'chat-1',
      role: 'coordinator',
    });

    expect(guidance).toContain('**Grounding document.**');
    expect(guidance).toContain('chatroom grounding view-template');
    expect(guidance).toContain(
      'chatroom grounding publish --chatroom-id="chat-1" --role="coordinator" << \'CHATROOM_GROUNDING_END\''
    );
  });

  test('names a custom implementation role label when one is supplied', () => {
    const guidance = getGroundingPublishGuidance({
      implementationRoleLabel: '`prime` or `refine`',
    });

    expect(guidance).toContain(
      'a change for the `prime` or `refine` that spans more than one file or surface'
    );
  });

  test('keeps the specifier and builder label by default', () => {
    const guidance = getGroundingPublishGuidance({});

    expect(guidance).toContain(
      'a change for the `specifier`/`builder` that spans more than one file or surface'
    );
  });
});

describe('grounding isolation', () => {
  test('the agentic-query prompt never advertises the grounding command group', () => {
    const rendered = renderAgenticQuerySystemPrompt({
      convexUrl: 'http://localhost:3210',
      chatroomId: 'chat-1',
      queryId: 'query-1',
    });

    expect(rendered).not.toContain('chatroom grounding');
  });
});
