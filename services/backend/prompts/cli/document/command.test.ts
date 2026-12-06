import { describe, expect, test } from 'vitest';

import {
  documentListCommand,
  documentPublishCommand,
  documentReadCommand,
  documentReviseCommand,
} from './command';

const LOCAL_CLI = 'CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom';

describe('document command generators', () => {
  test('publish names the kind and the file, with placeholders by default', () => {
    expect(documentPublishCommand()).toBe(
      'chatroom document publish --chatroom-id="<chatroom-id>" --role="<role>" --kind <kind> --from-file <path>'
    );
  });

  test('publish carries the given values and the invocation token', () => {
    expect(
      documentPublishCommand({
        cli: LOCAL_CLI,
        chatroomId: 'room-1',
        role: 'architect',
        kind: 'design',
        fromFile: '/tmp/design.md',
      })
    ).toBe(
      `${LOCAL_CLI} document publish --chatroom-id="room-1" --role="architect" --kind design --from-file /tmp/design.md`
    );
  });

  test('revise targets a document id and a file', () => {
    expect(documentReviseCommand({ role: 'reviewer', documentId: 'doc-9' })).toBe(
      'chatroom document revise --chatroom-id="<chatroom-id>" --role="reviewer" --document-id "doc-9" --from-file <path>'
    );
  });

  test('read prints the cited version as --expect-version', () => {
    expect(documentReadCommand()).toBe(
      'chatroom document read --chatroom-id="<chatroom-id>" --document-id "<documentId>" --expect-version "<n>"'
    );
    expect(
      documentReadCommand({ chatroomId: 'room-1', documentId: 'doc-9', expectVersion: '3' })
    ).toBe(
      'chatroom document read --chatroom-id="room-1" --document-id "doc-9" --expect-version "3"'
    );
  });

  test('read carries the role and can omit the version pin', () => {
    expect(
      documentReadCommand({
        chatroomId: 'room-1',
        role: 'builder',
        documentId: 'doc-9',
        expectVersion: null,
      })
    ).toBe('chatroom document read --chatroom-id="room-1" --role="builder" --document-id "doc-9"');
  });

  test('list names the room and the role', () => {
    expect(documentListCommand()).toBe(
      'chatroom document list --chatroom-id="<chatroom-id>" --role="<role>"'
    );
    expect(documentListCommand({ cli: LOCAL_CLI, chatroomId: 'room-1', role: 'builder' })).toBe(
      `${LOCAL_CLI} document list --chatroom-id="room-1" --role="builder"`
    );
  });
});
