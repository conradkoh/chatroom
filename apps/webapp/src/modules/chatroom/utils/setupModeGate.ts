import {
  normalizeChatroomType,
  type ChatroomType,
} from '@workspace/backend/src/domain/entities/chatroom';

/**
 * The manual setup checklist applies to main chatrooms only.
 * Unknown history means the status read has not settled, so the room is not in setup.
 */
export function isMainSetupMode(input: {
  chatroomType: ChatroomType | undefined;
  allMembersJoined: boolean;
  hasHistory: boolean | undefined;
}): boolean {
  return (
    normalizeChatroomType(input.chatroomType) === 'main' &&
    !input.allMembersJoined &&
    input.hasHistory === false
  );
}
