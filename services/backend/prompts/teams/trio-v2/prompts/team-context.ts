/**
 * Trio v2 team context: the permanent routes every role shares.
 */
export function getTrioV2TeamContext(): string {
  return `**Trio v2 team context:**
- \`coordinator\` routes every work package and owns the user conversation.
- \`prime\` implements normal scoped work.
- \`refine\` reworks existing changes with the Project Stability Pyramid.
- Every specialist returns to \`coordinator\`.
- Only \`coordinator\` hands off to \`user\`.`;
}
