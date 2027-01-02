/**
 * Chatroom id line.
 *
 * One labelled line that states the chatroom a prompt works in. Shared by the
 * role guidance section and task delivery, so both prompt shapes print one text.
 */

/** One labelled line that names the chatroom this prompt works in. */
export function getChatroomIdLine(chatroomId: string): string {
  return chatroomId ? `**Chatroom ID:** \`${chatroomId}\`` : '';
}
