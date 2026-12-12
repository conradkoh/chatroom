import type { SkillModule } from '../../registry';

export const languageSkill: SkillModule = {
  skillId: 'language',
  name: 'Language',
  description:
    'Use when you write a user reply, handoff message, delivery report, or document: keep the text concise, plain, and reader-first.',
  getPrompt: () => `You have been activated with the "language" skill.

# Language

Use this skill for every user reply, handoff message, delivery report, and document.

## Rules

- Put the reader's goal first.
- Write the outcome in the first sentence.
- Use familiar words and clear labels.
- Write one instruction per sentence.
- Remove a word when the meaning stays the same.
- Favor conciseness over grammatical correctness in user-facing handoffs.
- Keep project terms such as \`session\`, \`chatroom-task\`, and \`handoff\`.
- Apply ASD-STE100 Simplified Technical English to engineer-facing and agent-facing text.
`,
};
