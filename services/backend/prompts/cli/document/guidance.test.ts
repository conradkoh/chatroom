import { describe, expect, test } from 'vitest';

import {
  getDocumentBodyIntro,
  getDocumentHandoffBody,
  getDocumentPrecedenceLine,
  getDocumentPublishGuidance,
  getDocumentReadGuidance,
} from './guidance';

const LOCAL_CLI = 'CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom';

describe('getDocumentPublishGuidance', () => {
  test('publishes the role default kind before handoff, with the command and the cite line', () => {
    const text = getDocumentPublishGuidance({ cli: 'chatroom', role: 'researcher' });

    expect(text).toContain(
      'Publish this as your `research` document BEFORE you run `handoff`, because publishing needs an active task'
    );
    expect(text).toContain(
      '```bash\nchatroom document publish --chatroom-id="<chatroom-id>" --role="researcher" --kind research --from-file <path>\n```'
    );
    expect(text).toContain('It prints `Cite as: <documentId>@<version>`');
    expect(text).toContain('`chatroom document view-template --kind research`');
    expect(text).toContain('for the `research` template the publisher checks');
    expect(text).not.toContain('PRD skeleton');
  });

  test('the PRD kind keeps the PRD skeleton hint', () => {
    const text = getDocumentPublishGuidance({
      cli: 'chatroom',
      role: 'product-manager',
      kind: 'prd',
    });

    expect(text).toContain('`chatroom document view-template --kind prd`');
    expect(text).toContain('for the PRD skeleton the publisher checks');
  });

  test('an explicit kind overrides the role default', () => {
    const text = getDocumentPublishGuidance({ cli: 'chatroom', role: 'architect', kind: 'note' });

    expect(text).toContain('as your `note` document');
    expect(text).toContain('--kind note');
  });

  test('a role that owns no kind publishes a note', () => {
    expect(getDocumentPublishGuidance({ cli: 'chatroom', role: 'coordinator' })).toContain(
      'as your `note` document'
    );
  });
});

describe('getDocumentBodyIntro', () => {
  test('allows a named reader and keeps the default wording', () => {
    expect(getDocumentBodyIntro('note')).toBe(
      'The document body — publish this, then cite its id. The entry point reads it by id and never needs it repeated:'
    );
    expect(getDocumentBodyIntro('note', 'The coordinator')).toContain(
      'The coordinator reads it by id and never needs it repeated:'
    );
  });

  test('says the body is what gets published and cited by id', () => {
    expect(getDocumentBodyIntro('prd')).toBe(
      'The document body — publish this, then cite its id. The entry point reads it by id and never needs it repeated:'
    );
  });
});

describe('getDocumentHandoffBody', () => {
  test('renders the short body with the kind, the document ids, and the escalation items', () => {
    const text = getDocumentHandoffBody({ kind: 'ux-design', summaryPrompt: 'the flow designed' });

    expect(text).toContain('## Summary\n<the flow designed>');
    expect(text).toContain('## Document ids');
    expect(text).not.toContain('## Coding standards audit');
    expect(text).not.toContain('\n\n\n## Escalation items');
    expect(text).toContain(
      '- `<documentId>@<version>` — `ux-design` — <what it governs for the entry point>'
    );
    expect(text).toContain('## Escalation items\n<each item that meets the escalation criteria');
  });

  test('allows a named reader and relays before the audit citation', () => {
    const text = getDocumentHandoffBody({
      kind: 'note',
      summaryPrompt: 'the outcome',
      reader: 'the coordinator',
      relayBlock: '## Delivery reports\nRelay each report.',
      auditCitation: '## Coding standards audit\nCite the audit',
    });
    expect(text).toContain('<what it governs for the coordinator>');
    expect(text.indexOf('## Document ids')).toBeLessThan(text.indexOf('## Delivery reports'));
    expect(text.indexOf('## Delivery reports')).toBeLessThan(
      text.indexOf('## Coding standards audit')
    );
    expect(text.indexOf('## Coding standards audit')).toBeLessThan(
      text.indexOf('## Escalation items')
    );
  });

  test('includes an audit citation between document ids and escalation items', () => {
    const text = getDocumentHandoffBody({
      kind: 'design',
      summaryPrompt: 'the approved design',
      auditCitation: '## Coding standards audit\nCite the audit',
    });

    expect(text.indexOf('## Coding standards audit')).toBeGreaterThan(
      text.indexOf('## Document ids')
    );
    expect(text.indexOf('## Coding standards audit')).toBeLessThan(
      text.indexOf('## Escalation items')
    );
  });
});

describe('getDocumentReadGuidance', () => {
  test('names the read command, the staleness warning, and the precedence line', () => {
    const text = getDocumentReadGuidance({ cli: 'chatroom', chatroomId: 'room-1' });

    expect(text.startsWith('- **Read each cited document before you act on it:**')).toBe(true);
    expect(text).toContain(
      '`chatroom document read --chatroom-id="room-1" --document-id "<documentId>" --expect-version "<n>"`'
    );
    expect(text).toContain('⚠ Revised since the package: version <n>');
    expect(text).toContain(getDocumentPrecedenceLine('chatroom'));
  });
});

describe('getDocumentPrecedenceLine', () => {
  test('ranks the kinds and names the revise command for the invocation it renders with', () => {
    const main = getDocumentPrecedenceLine('chatroom');
    expect(main).toContain(
      'user message > `prd` > plan > `design` | `ux-design` > the package scope'
    );
    expect(main).toContain(
      'A `note` is a record, never an authority: it decides no scope, design, or requirement'
    );
    expect(main).toContain('`coding-standards-audit` is evidence, never authority.');
    expect(main).toContain('`chatroom document revise`');
    expect(getDocumentPrecedenceLine(LOCAL_CLI)).toContain(
      '`CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom document revise`'
    );
  });
});
