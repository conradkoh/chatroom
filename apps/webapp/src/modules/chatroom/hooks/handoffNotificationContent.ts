import { resolveEphemeralChildDisplayName } from '../components/ephemeral/ephemeralRowState';
import type { HandoffNotificationTarget } from '../context/ChatroomListingContext';

export type HandoffNotificationContentInput = Pick<
  HandoffNotificationTarget,
  | 'type'
  | 'name'
  | 'teamName'
  | 'parentName'
  | 'branch'
  | 'rememberedBranch'
  | 'defaultBranch'
  | 'missingParent'
  | 'sensitive'
>;

const BODY = 'Tasks complete';
const FALLBACK_TITLE = 'Chatroom';

export function buildHandoffNotificationContent(
  chatroom: HandoffNotificationContentInput,
  privacyModeActive: boolean
): {
  title: string;
  body: string;
} {
  if (chatroom.type === 'ephemeral') {
    const { displayName } = resolveEphemeralChildDisplayName(
      {
        name: chatroom.name,
        branch: chatroom.branch,
        rememberedBranch: chatroom.rememberedBranch,
        effectiveSensitive: chatroom.sensitive === true,
        missingParent: chatroom.missingParent === true,
        parentDisplayName: chatroom.parentName,
      },
      privacyModeActive
    );
    return { title: displayName, body: BODY };
  }
  const name = chatroom.name?.trim();
  const teamName = chatroom.teamName?.trim();
  return { title: name || teamName || FALLBACK_TITLE, body: BODY };
}
