/**
 * Helpers for role-scoped daemon state keys.
 *
 * Role-scoped maps and sets key entries as `${chatroomId}:${role}` or
 * `${chatroomId}:${role.toLowerCase()}:${taskId}`. These helpers read the role
 * names back and count one role's entries for `chatroom debug`.
 */

/** Role names encoded in `keys` for `chatroomId`, lowercased. */
export function rolesInRoleKeys(chatroomId: string, keys: Iterable<string>): Set<string> {
  const prefix = `${chatroomId}:`;
  const roles = new Set<string>();
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    const [role] = key.slice(prefix.length).split(':');
    if (role) roles.add(role.toLowerCase());
  }
  return roles;
}

/** Number of `keys` that belong to `role` in `chatroomId`. */
export function countRoleKeys(chatroomId: string, role: string, keys: Iterable<string>): number {
  const prefix = `${chatroomId}:${role.toLowerCase()}`;
  let count = 0;
  for (const key of keys) {
    if (key === prefix || key.startsWith(`${prefix}:`)) count += 1;
  }
  return count;
}
