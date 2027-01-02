import { formatBranchLabel, shouldMaskBranch } from '../components/ephemeral/ephemeralRowState';
import type { HandoffNotificationTarget } from '../context/ChatroomListingContext';

export type HandoffNotificationContentInput = Pick<
  HandoffNotificationTarget,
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
const FALLBACK_PARENT_NAME = 'Chatroom';
const TITLE_SEPARATOR = ' · ';

export function buildHandoffNotificationContent(
  chatroom: HandoffNotificationContentInput,
  privacyModeActive: boolean
): {
  title: string;
  body: string;
} {
  const branch = formatBranchLabel(
    chatroom,
    shouldMaskBranch(chatroom.sensitive === true, privacyModeActive)
  );
  if (branch !== null && chatroom.missingParent !== true) {
    const parent = chatroom.parentName?.trim() || FALLBACK_PARENT_NAME;
    return { title: `${parent}${TITLE_SEPARATOR}${branch}`, body: BODY };
  }
  const name = chatroom.name?.trim();
  const teamName = chatroom.teamName?.trim();
  return { title: name || teamName || FALLBACK_TITLE, body: BODY };
}
